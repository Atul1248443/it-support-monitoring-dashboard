const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createApp } = require('../src/app');
const ssrf = require('../src/ssrf');

const USER = 'monitor-admin';
const PASS = 'correct horse battery staple';
// Every request in this file is sent with valid credentials unless a test says otherwise.
const authed = () => ({
  get: (p) => request(app).get(p).auth(USER, PASS),
  post: (p) => request(app).post(p).auth(USER, PASS),
  patch: (p) => request(app).patch(p).auth(USER, PASS),
  delete: (p) => request(app).delete(p).auth(USER, PASS),
});

let mongod;
let app;
let target; // a tiny HTTP server the health checker can probe
let targetUrl;

before(async () => {
  // The first start can be slow (antivirus scan of the freshly downloaded binary), so allow 60 s.
  mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 60000 } });
  await mongoose.connect(mongod.getUri());
  app = createApp({ auth: { username: USER, password: PASS } });
  // The local test server lives on 127.0.0.1, which the SSRF filter blocks by default.
  ssrf.setTestOverrides({ allowAddresses: ['127.0.0.1'] });

  target = http.createServer((req, res) => {
    res.statusCode = req.url === '/broken' ? 500 : 200;
    res.end('ok');
  });
  await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
  targetUrl = `http://127.0.0.1:${target.address().port}`;
});

after(async () => {
  ssrf.setTestOverrides({});
  await mongoose.disconnect();
  await mongod.stop();
  target.close();
});

test('GET /api/health reports the database as connected', async () => {
  const res = await authed().get('/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
  assert.equal(res.body.database, 'connected');
});

test('GET /api/metrics returns CPU, memory, disk and system info', async () => {
  const res = await authed().get('/api/metrics');
  assert.equal(res.status, 200);
  assert.ok(res.body.cpu.percent >= 0 && res.body.cpu.percent <= 100);
  assert.ok(res.body.memory.percent > 0 && res.body.memory.percent <= 100);
  assert.ok(res.body.memory.totalBytes > res.body.memory.usedBytes);
  assert.ok('percent' in res.body.disk);
  assert.ok(res.body.system.hostname);

  const history = await authed().get('/api/metrics/history');
  assert.equal(history.status, 200);
  assert.ok(Array.isArray(history.body));
  assert.ok(history.body.length >= 1);
});

test('incidents: create, list, update status, filter, delete', async () => {
  const created = await authed()
    .post('/api/incidents')
    .send({ title: 'VPN not connecting', severity: 'high', affectedSystem: 'VPN' });
  assert.equal(created.status, 201);
  assert.equal(created.body.status, 'open');
  assert.equal(created.body.resolvedAt, null);
  const id = created.body.id;

  const resolved = await authed().patch(`/api/incidents/${id}`).send({ status: 'resolved' });
  assert.equal(resolved.status, 200);
  assert.equal(resolved.body.status, 'resolved');
  assert.ok(resolved.body.resolvedAt);

  const reopened = await authed().patch(`/api/incidents/${id}`).send({ status: 'investigating' });
  assert.equal(reopened.body.resolvedAt, null);

  const open = await authed().get('/api/incidents?status=investigating');
  assert.equal(open.body.length, 1);
  const none = await authed().get('/api/incidents?status=resolved');
  assert.equal(none.body.length, 0);

  const deleted = await authed().delete(`/api/incidents/${id}`);
  assert.equal(deleted.status, 204);
  const gone = await authed().delete(`/api/incidents/${id}`);
  assert.equal(gone.status, 404);
});

test('incidents: validation errors return 400', async () => {
  const noTitle = await authed().post('/api/incidents').send({ severity: 'low' });
  assert.equal(noTitle.status, 400);

  const badSeverity = await authed().post('/api/incidents').send({ title: 'x', severity: 'banana' });
  assert.equal(badSeverity.status, 400);

  const badId = await authed().patch('/api/incidents/not-an-id').send({ status: 'open' });
  assert.equal(badId.status, 400);

  const badJson = await authed().post('/api/incidents').set('Content-Type', 'application/json').send('{oops');
  assert.equal(badJson.status, 400);
});

test('services: a healthy URL is reported up, a failing one down', async () => {
  const up = await authed().post('/api/services').send({ name: 'Local OK', url: `${targetUrl}/ok` });
  assert.equal(up.status, 201);
  assert.equal(up.body.status, 'up');
  assert.equal(up.body.uptimePercent, 100);
  assert.ok(up.body.lastResponseTimeMs >= 0);

  const broken = await authed().post('/api/services').send({ name: 'Local 500', url: `${targetUrl}/broken` });
  assert.equal(broken.body.status, 'down');
  assert.equal(broken.body.uptimePercent, 0);

  // Nothing is listening on port 1, so the connection is refused.
  const refused = await authed().post('/api/services').send({ name: 'Refused', url: 'http://127.0.0.1:1/' });
  assert.equal(refused.body.status, 'down');

  const list = await authed().get('/api/services');
  assert.equal(list.body.length, 3);

  const recheck = await authed().post(`/api/services/${up.body.id}/check`);
  assert.equal(recheck.status, 200);

  const history = await authed().get(`/api/services/${up.body.id}/history`);
  assert.equal(history.body.length, 2);

  const removed = await authed().delete(`/api/services/${up.body.id}`);
  assert.equal(removed.status, 204);
});

test('services: invalid input is rejected', async () => {
  const noUrl = await authed().post('/api/services').send({ name: 'No URL' });
  assert.equal(noUrl.status, 400);
  const badScheme = await authed().post('/api/services').send({ name: 'FTP', url: 'ftp://example.com' });
  assert.equal(badScheme.status, 400);
  const notUrl = await authed().post('/api/services').send({ name: 'Junk', url: 'not a url' });
  assert.equal(notUrl.status, 400);
});

test('unknown API routes return a JSON 404', async () => {
  const res = await authed().get('/api/nope');
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'Not found');
});

// ---------------------------------------------------------------------------------------------
// Basic Authentication
// ---------------------------------------------------------------------------------------------
const PROTECTED = [
  ['get', '/api/metrics'],
  ['get', '/api/metrics/history'],
  ['get', '/api/services'],
  ['post', '/api/services'],
  ['get', '/api/incidents'],
  ['post', '/api/incidents'],
  ['patch', '/api/incidents/64b7f0f4f4f4f4f4f4f4f4f4'],
  ['delete', '/api/incidents/64b7f0f4f4f4f4f4f4f4f4f4'],
  ['delete', '/api/services/64b7f0f4f4f4f4f4f4f4f4f4'],
  ['get', '/api/does-not-exist'],
];

test('auth: requests without credentials get 401 and a Basic challenge', async () => {
  for (const [method, path] of PROTECTED) {
    const res = await request(app)[method](path).send({});
    assert.equal(res.status, 401, `${method.toUpperCase()} ${path}`);
    assert.match(res.headers['www-authenticate'], /^Basic realm=/);
    assert.equal(res.body.error, 'Authentication required');
  }
});

test('auth: wrong password, wrong username and malformed headers get 401', async () => {
  assert.equal((await request(app).get('/api/incidents').auth(USER, 'wrong')).status, 401);
  assert.equal((await request(app).get('/api/incidents').auth('someone-else', PASS)).status, 401);
  assert.equal((await request(app).get('/api/incidents').auth('', '')).status, 401);
  assert.equal((await request(app).get('/api/incidents').auth(USER, `${PASS} `)).status, 401); // trailing space
  assert.equal((await request(app).get('/api/incidents').set('Authorization', 'Bearer abc')).status, 401);
  assert.equal((await request(app).get('/api/incidents').set('Authorization', 'Basic !!!notbase64')).status, 401);
  const noColon = Buffer.from('justausername').toString('base64');
  assert.equal((await request(app).get('/api/incidents').set('Authorization', `Basic ${noColon}`)).status, 401);
});

test('auth: valid credentials are accepted, including a password containing a colon', async () => {
  assert.equal((await request(app).get('/api/incidents').auth(USER, PASS)).status, 200);

  const colonApp = createApp({ auth: { username: 'u', password: 'pa:ss:word' } });
  assert.equal((await request(colonApp).get('/api/incidents').auth('u', 'pa:ss:word')).status, 200);
  assert.equal((await request(colonApp).get('/api/incidents').auth('u', 'pa')).status, 401);
});

test('auth: /api/health stays public for Render health checks and leaks nothing sensitive', async () => {
  const res = await request(app).get('/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body).sort(), ['apiUptimeSeconds', 'database', 'status']);
});

test('auth: the app refuses to start without credentials unless explicitly disabled', () => {
  assert.throws(() => createApp({ auth: null, authDisabled: false }), /not configured/);
  assert.doesNotThrow(() => createApp({ auth: null, authDisabled: true }));
});

test('auth: unauthenticated requests are rejected before the body is parsed', async () => {
  const res = await request(app).post('/api/incidents').set('Content-Type', 'application/json').send('{oops');
  assert.equal(res.status, 401);
});

test('auth: CORS is off by default', async () => {
  const res = await request(app).get('/api/health').set('Origin', 'https://evil.example');
  assert.equal(res.headers['access-control-allow-origin'], undefined);
});

// ---------------------------------------------------------------------------------------------
// SSRF through the API (the real, default rules: no test overrides)
// ---------------------------------------------------------------------------------------------
test('ssrf: the API rejects unsafe service URLs with a safe 400', async () => {
  ssrf.setTestOverrides({}); // back to production rules
  try {
    const unsafe = [
      'http://127.0.0.1/',
      'http://localhost:5000/api/health',
      'http://[::1]/',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.5/',
      'http://192.168.1.1/',
      'http://2130706433/', // decimal form of 127.0.0.1
      'http://0x7f.0.0.1/',
      'http://metadata.google.internal/',
      'file:///etc/passwd',
      'ftp://example.com/',
      'http://user:secret@example.com/',
    ];
    for (const url of unsafe) {
      const res = await authed().post('/api/services').send({ name: 'x', url });
      assert.equal(res.status, 400, url);
      assert.ok(Array.isArray(res.body.details) || res.body.error, url);
      assert.doesNotMatch(JSON.stringify(res.body), /ECONN|127\.0\.0\.1:|stack|at /, url);
    }
    const stored = await authed().get('/api/services');
    assert.ok(!stored.body.some((s) => unsafe.includes(s.url)), 'unsafe URLs must not be stored');
  } finally {
    ssrf.setTestOverrides({ allowAddresses: ['127.0.0.1'] });
  }
});

test('ssrf: a service that was stored with a now-blocked URL is reported down, not requested', async () => {
  // Simulate old data / direct DB edits that bypass the API validation.
  const { Service } = require('../src/models');
  const doc = await Service.collection.insertOne({
    name: 'legacy', url: 'http://169.254.169.254/latest/meta-data/', status: 'unknown', history: [], selfCheck: false,
    createdAt: new Date(), updatedAt: new Date(),
  });
  ssrf.setTestOverrides({});
  try {
    const res = await authed().post(`/api/services/${doc.insertedId}/check`);
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'down');
    assert.match(res.body.lastCheckedAt, /T/);
    const history = await authed().get(`/api/services/${doc.insertedId}/history`);
    assert.match(history.body[0].error, /blocked/);
  } finally {
    ssrf.setTestOverrides({ allowAddresses: ['127.0.0.1'] });
    await Service.deleteOne({ _id: doc.insertedId });
  }
});

test('ssrf: the built-in self check may use loopback, but only when flagged by server code', async () => {
  const { Service } = require('../src/models');
  const config = require('../src/config');
  const probeServer = http.createServer((req, res) => res.end('ok'));
  await new Promise((r) => probeServer.listen(0, '127.0.0.1', r));
  const originalPort = config.port;
  config.port = probeServer.address().port;
  ssrf.setTestOverrides({});
  try {
    const selfDoc = await Service.create({ name: 'self', url: 'http://127.0.0.1:1/api/health', selfCheck: true });
    const res = await authed().post(`/api/services/${selfDoc.id}/check`);
    assert.equal(res.body.status, 'up');

    // The API can never create such a service: selfCheck in the body is ignored and the URL is refused.
    const viaApi = await authed().post('/api/services').send({ name: 'sneaky', url: 'http://127.0.0.1/', selfCheck: true });
    assert.equal(viaApi.status, 400);
    await Service.deleteOne({ _id: selfDoc._id });
  } finally {
    config.port = originalPort;
    ssrf.setTestOverrides({ allowAddresses: ['127.0.0.1'] });
    probeServer.close();
  }
});
