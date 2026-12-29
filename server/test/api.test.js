const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createApp } = require('../src/app');

let mongod;
let app;
let target; // a tiny HTTP server the health checker can probe
let targetUrl;

before(async () => {
  // The first start can be slow (antivirus scan of the freshly downloaded binary), so allow 60 s.
  mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 60000 } });
  await mongoose.connect(mongod.getUri());
  app = createApp();

  target = http.createServer((req, res) => {
    res.statusCode = req.url === '/broken' ? 500 : 200;
    res.end('ok');
  });
  await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
  targetUrl = `http://127.0.0.1:${target.address().port}`;
});

after(async () => {
  await mongoose.disconnect();
  await mongod.stop();
  target.close();
});

test('GET /api/health reports the database as connected', async () => {
  const res = await request(app).get('/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
  assert.equal(res.body.database, 'connected');
});

test('GET /api/metrics returns CPU, memory, disk and system info', async () => {
  const res = await request(app).get('/api/metrics');
  assert.equal(res.status, 200);
  assert.ok(res.body.cpu.percent >= 0 && res.body.cpu.percent <= 100);
  assert.ok(res.body.memory.percent > 0 && res.body.memory.percent <= 100);
  assert.ok(res.body.memory.totalBytes > res.body.memory.usedBytes);
  assert.ok('percent' in res.body.disk);
  assert.ok(res.body.system.hostname);

  const history = await request(app).get('/api/metrics/history');
  assert.equal(history.status, 200);
  assert.ok(Array.isArray(history.body));
  assert.ok(history.body.length >= 1);
});

test('incidents: create, list, update status, filter, delete', async () => {
  const created = await request(app)
    .post('/api/incidents')
    .send({ title: 'VPN not connecting', severity: 'high', affectedSystem: 'VPN' });
  assert.equal(created.status, 201);
  assert.equal(created.body.status, 'open');
  assert.equal(created.body.resolvedAt, null);
  const id = created.body.id;

  const resolved = await request(app).patch(`/api/incidents/${id}`).send({ status: 'resolved' });
  assert.equal(resolved.status, 200);
  assert.equal(resolved.body.status, 'resolved');
  assert.ok(resolved.body.resolvedAt);

  const reopened = await request(app).patch(`/api/incidents/${id}`).send({ status: 'investigating' });
  assert.equal(reopened.body.resolvedAt, null);

  const open = await request(app).get('/api/incidents?status=investigating');
  assert.equal(open.body.length, 1);
  const none = await request(app).get('/api/incidents?status=resolved');
  assert.equal(none.body.length, 0);

  const deleted = await request(app).delete(`/api/incidents/${id}`);
  assert.equal(deleted.status, 204);
  const gone = await request(app).delete(`/api/incidents/${id}`);
  assert.equal(gone.status, 404);
});

test('incidents: validation errors return 400', async () => {
  const noTitle = await request(app).post('/api/incidents').send({ severity: 'low' });
  assert.equal(noTitle.status, 400);

  const badSeverity = await request(app).post('/api/incidents').send({ title: 'x', severity: 'banana' });
  assert.equal(badSeverity.status, 400);

  const badId = await request(app).patch('/api/incidents/not-an-id').send({ status: 'open' });
  assert.equal(badId.status, 400);

  const badJson = await request(app).post('/api/incidents').set('Content-Type', 'application/json').send('{oops');
  assert.equal(badJson.status, 400);
});

test('services: a healthy URL is reported up, a failing one down', async () => {
  const up = await request(app).post('/api/services').send({ name: 'Local OK', url: `${targetUrl}/ok` });
  assert.equal(up.status, 201);
  assert.equal(up.body.status, 'up');
  assert.equal(up.body.uptimePercent, 100);
  assert.ok(up.body.lastResponseTimeMs >= 0);

  const broken = await request(app).post('/api/services').send({ name: 'Local 500', url: `${targetUrl}/broken` });
  assert.equal(broken.body.status, 'down');
  assert.equal(broken.body.uptimePercent, 0);

  // Nothing is listening on port 1, so the connection is refused.
  const refused = await request(app).post('/api/services').send({ name: 'Refused', url: 'http://127.0.0.1:1/' });
  assert.equal(refused.body.status, 'down');

  const list = await request(app).get('/api/services');
  assert.equal(list.body.length, 3);

  const recheck = await request(app).post(`/api/services/${up.body.id}/check`);
  assert.equal(recheck.status, 200);

  const history = await request(app).get(`/api/services/${up.body.id}/history`);
  assert.equal(history.body.length, 2);

  const removed = await request(app).delete(`/api/services/${up.body.id}`);
  assert.equal(removed.status, 204);
});

test('services: invalid input is rejected', async () => {
  const noUrl = await request(app).post('/api/services').send({ name: 'No URL' });
  assert.equal(noUrl.status, 400);
  const badScheme = await request(app).post('/api/services').send({ name: 'FTP', url: 'ftp://example.com' });
  assert.equal(badScheme.status, 400);
  const notUrl = await request(app).post('/api/services').send({ name: 'Junk', url: 'not a url' });
  assert.equal(notUrl.status, 400);
});

test('unknown API routes return a JSON 404', async () => {
  const res = await request(app).get('/api/nope');
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'Not found');
});
