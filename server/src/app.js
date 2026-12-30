const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const metrics = require('./systemMetrics');
const { Service, Incident } = require('./models');
const { checkService } = require('./healthChecker');
const config = require('./config');
const { basicAuth } = require('./auth');
const { assertSafeUrl, isUnsafeUrlError } = require('./ssrf');

const startedAt = Date.now();

/** Wrap async route handlers so rejected promises reach the error middleware. */
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function findOr404(Model, label) {
  return async (req, res, next) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: `Invalid ${label} id` });
    }
    const doc = await Model.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: `${label} not found` });
    req.doc = doc;
    next();
  };
}

function createApp({ auth = config.auth, authDisabled = config.authDisabled, corsOrigins = config.corsOrigins } = {}) {
  // Fail closed: never start an unauthenticated API by accident.
  if (!auth && !authDisabled) throw new Error('Basic Authentication is not configured (BASIC_AUTH_USER / BASIC_AUTH_PASSWORD)');

  const app = express();
  app.disable('x-powered-by');
  if (config.isProduction) app.set('trust proxy', 1); // Render terminates TLS in front of the app

  app.use((_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'no-store');
    next();
  });
  // Same-origin by default (Vite proxy, nginx, Render rewrite). Cross-origin only for listed origins.
  if (corsOrigins.length) app.use(cors({ origin: corsOrigins }));
  // ---- API health: deliberately PUBLIC (no credentials) so Render/Docker health checks work.
  // It reveals nothing except "ok/degraded" and the database state.
  app.get('/api/health', (_req, res) => {
    const dbConnected = mongoose.connection.readyState === 1;
    res.status(dbConnected ? 200 : 503).json({
      status: dbConnected ? 'ok' : 'degraded',
      database: dbConnected ? 'connected' : 'disconnected',
      apiUptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    });
  });

  // ---- Everything below this line requires Basic Authentication ----
  if (!authDisabled) app.use('/api', basicAuth(auth));
  app.use(express.json({ limit: '100kb' })); // parsed only for authenticated callers

  // ---- System metrics ----
  app.get('/api/metrics', wrap(async (_req, res) => res.json(await metrics.getLatest())));
  app.get('/api/metrics/history', (_req, res) => res.json(metrics.getHistory()));

  // ---- Services ----
  app.get('/api/services', wrap(async (_req, res) => {
    res.json(await Service.find().sort({ createdAt: 1 }));
  }));

  app.post('/api/services', wrap(async (req, res) => {
    const { name, url } = req.body || {};
    try {
      await assertSafeUrl(url); // syntax + DNS check; unreachable hosts are still allowed (shown as "down")
    } catch (err) {
      if (isUnsafeUrlError(err)) return res.status(400).json({ error: 'Validation failed', details: [err.message] });
    }
    const service = await Service.create({ name, url });
    await checkService(service); // give immediate feedback instead of "unknown"
    res.status(201).json(service);
  }));

  app.post('/api/services/:id/check', findOr404(Service, 'Service'), wrap(async (req, res) => {
    await checkService(req.doc);
    res.json(req.doc);
  }));

  app.get('/api/services/:id/history', findOr404(Service, 'Service'), (req, res) => {
    res.json(req.doc.history);
  });

  app.delete('/api/services/:id', findOr404(Service, 'Service'), wrap(async (req, res) => {
    await req.doc.deleteOne();
    res.status(204).end();
  }));

  // ---- Incidents ----
  app.get('/api/incidents', wrap(async (req, res) => {
    const filter = {};
    if (req.query.status) filter.status = String(req.query.status);
    res.json(await Incident.find(filter).sort({ createdAt: -1 }));
  }));

  app.post('/api/incidents', wrap(async (req, res) => {
    const { title, description, severity, affectedSystem } = req.body || {};
    const incident = await Incident.create({ title, description, severity, affectedSystem });
    res.status(201).json(incident);
  }));

  app.patch('/api/incidents/:id', findOr404(Incident, 'Incident'), wrap(async (req, res) => {
    const allowed = ['title', 'description', 'severity', 'status', 'affectedSystem'];
    for (const key of allowed) {
      if (req.body && req.body[key] !== undefined) req.doc[key] = req.body[key];
    }
    // Keep resolvedAt in step with the status
    if (req.doc.isModified('status')) {
      req.doc.resolvedAt = req.doc.status === 'resolved' ? new Date() : null;
    }
    await req.doc.save();
    res.json(req.doc);
  }));

  app.delete('/api/incidents/:id', findOr404(Incident, 'Incident'), wrap(async (req, res) => {
    await req.doc.deleteOne();
    res.status(204).end();
  }));

  // ---- 404 + error handling ----
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err.name === 'ValidationError') {
      const details = Object.values(err.errors).map((e) => e.message);
      return res.status(400).json({ error: 'Validation failed', details });
    }
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request body is too large' });
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Request body is not valid JSON' });
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

module.exports = { createApp };
