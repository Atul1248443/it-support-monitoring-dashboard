// SSRF protection tests. These need no database: they use throw-away local HTTP servers and a
// fake DNS resolver. Local servers listen on 127.0.0.1, which is blocked by default, so the tests
// that need to reach them allow exactly that one address via setTestOverrides().
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const ssrf = require('../src/ssrf');
const { probe } = require('../src/healthChecker');

const { isBlockedIp, isBlockedHostname, parseSafeUrl, assertSafeUrl, safeFetch } = ssrf;

const rejects = (promise, code) => assert.rejects(promise, (err) => err instanceof ssrf.SsrfError && err.code === code);
const throwsCode = (fn, code) => assert.throws(fn, (err) => err instanceof ssrf.SsrfError && err.code === code);

let server;
let port;
let hits = 0;
const open = new Set();

before(async () => {
  server = http.createServer((req, res) => {
    hits++;
    const url = new URL(req.url, 'http://x');
    switch (url.pathname) {
      case '/ok':
        return res.end('hello');
      case '/redirect-relative':
        res.writeHead(302, { Location: '/ok' });
        return res.end();
      case '/redirect-metadata':
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        return res.end();
      case '/redirect-localhost':
        res.writeHead(302, { Location: 'http://localhost:1/' });
        return res.end();
      case '/redirect-file':
        res.writeHead(302, { Location: 'file:///etc/passwd' });
        return res.end();
      case '/redirect-private-dns':
        res.writeHead(302, { Location: 'http://evil.test/' });
        return res.end();
      case '/redirect-loop':
        res.writeHead(302, { Location: '/redirect-loop' });
        return res.end();
      case '/redirect-garbage':
        res.writeHead(302, { Location: 'http://[::bad' });
        return res.end();
      case '/hang': // never answers
        open.add(res);
        return undefined;
      case '/big-declared':
        res.writeHead(200, { 'Content-Length': String(50 * 1024 * 1024) });
        return res.write('x');
      case '/big-chunked': {
        res.writeHead(200); // no Content-Length: endless stream
        const t = setInterval(() => res.write(Buffer.alloc(64 * 1024, 'x')), 1);
        res.on('close', () => clearInterval(t));
        return undefined;
      }
      default:
        res.statusCode = 404;
        return res.end('nope');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});

after(async () => {
  ssrf.setTestOverrides({});
  for (const res of open) res.destroy();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

afterEach(() => ssrf.setTestOverrides({}));
const allowLocal = (resolver) => ssrf.setTestOverrides({ allowAddresses: ['127.0.0.1'], resolver });
const fakeDns = (table) => async (host) => {
  if (!table[host]) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
  return table[host].map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
};

// ---------------------------------------------------------------------------------------------
test('isBlockedIp: loopback, private, link-local and reserved IPv4 are blocked', () => {
  for (const ip of [
    '127.0.0.1', '127.255.255.254', '0.0.0.0', '10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.255',
    '192.168.0.1', '169.254.169.254', '169.254.0.1', '100.64.0.1', '192.0.0.1', '192.0.2.1', '198.18.0.1',
    '198.51.100.1', '203.0.113.1', '224.0.0.1', '239.255.255.255', '240.0.0.1', '255.255.255.255',
  ]) assert.equal(isBlockedIp(ip), true, ip);
});

test('isBlockedIp: public IPv4 is allowed (including the edges of private ranges)', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.15.255.255', '172.32.0.1', '11.0.0.1', '192.167.255.255', '169.253.0.1', '100.63.255.255'])
    assert.equal(isBlockedIp(ip), false, ip);
});

test('isBlockedIp: loopback, unique-local, link-local, mapped and reserved IPv6 are blocked', () => {
  for (const ip of [
    '::', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:8.8.8.8', '64:ff9b::7f00:1',
    'fc00::1', 'fd12:3456:789a::1', 'fe80::1', 'fe80::1234:5678', 'fec0::1', 'ff02::1', '2001:db8::1', '2002:7f00:1::', '100::1',
  ]) assert.equal(isBlockedIp(ip), true, ip);
});

test('isBlockedIp: public IPv6 is allowed; garbage is refused', () => {
  assert.equal(isBlockedIp('2606:4700:4700::1111'), false);
  assert.equal(isBlockedIp('2001:4860:4860::8888'), false);
  assert.equal(isBlockedIp('not-an-ip'), true);
  assert.equal(isBlockedIp(''), true);
});

test('isBlockedHostname: localhost and internal suffixes', () => {
  for (const h of ['localhost', 'LOCALHOST', 'localhost.', 'app.localhost', 'printer.local', 'metadata.google.internal', 'db.corp', 'x.lan'])
    assert.equal(isBlockedHostname(h), true, h);
  for (const h of ['example.com', 'localhost.example.com', 'notlocal.com', 'internal.example.org'])
    assert.equal(isBlockedHostname(h), false, h);
});

test('parseSafeUrl: rejects bad schemes, credentials, malformed URLs', () => {
  for (const u of ['file:///etc/passwd', 'ftp://example.com', 'gopher://example.com', 'javascript:alert(1)', 'data:text/plain,hi', 'ws://example.com'])
    throwsCode(() => parseSafeUrl(u), 'UNSAFE_PROTOCOL');
  throwsCode(() => parseSafeUrl('http://user:pass@example.com/'), 'CREDENTIALS_IN_URL');
  throwsCode(() => parseSafeUrl('http://user@example.com/'), 'CREDENTIALS_IN_URL');
  for (const u of ['', 'not a url', 'http://', 'http://[::1', '//example.com', null, undefined, 42, {}, 'http://' + 'a'.repeat(3000)])
    throwsCode(() => parseSafeUrl(u), 'INVALID_URL');
});

test('parseSafeUrl: rejects localhost, private/loopback literals and every IP-obfuscation trick', () => {
  for (const u of [
    'http://localhost/', 'http://LOCALHOST:8080/', 'http://foo.localhost/', 'http://127.0.0.1/', 'http://127.1/',
    'http://2130706433/', 'http://0x7f000001/', 'http://0x7f.0.0.1/', 'http://017700000001/', 'http://0/', 'http://0.0.0.0/',
    'http://[::1]/', 'http://[0:0:0:0:0:0:0:1]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://[::]/',
    'http://10.1.2.3/', 'http://172.20.0.1/', 'http://192.168.0.10/', 'http://169.254.169.254/', 'http://[fe80::1]/',
    'http://[fd00::1]/', 'https://metadata.google.internal/', 'http://printer.local/', 'http://localhost./',
    'http://127.0.0.1.:80/',
  ]) throwsCode(() => parseSafeUrl(u), 'BLOCKED_ADDRESS');
});

test('parseSafeUrl: accepts ordinary public http(s) URLs', () => {
  for (const u of ['http://example.com', 'https://example.com:8443/path?q=1', 'https://8.8.8.8/', 'http://[2606:4700:4700::1111]/'])
    assert.ok(parseSafeUrl(u));
});

// ---------------------------------------------------------------------------------------------
test('DNS: a host name that resolves to a private/loopback address is blocked', async () => {
  ssrf.setTestOverrides({ resolver: fakeDns({ 'internal.example.com': ['10.0.0.5'], 'loop.example.com': ['127.0.0.1'], 'v6.example.com': ['::1'], 'meta.example.com': ['169.254.169.254'] }) });
  for (const host of ['internal.example.com', 'loop.example.com', 'v6.example.com', 'meta.example.com'])
    await rejects(assertSafeUrl(`http://${host}/`), 'BLOCKED_ADDRESS');
});

test('DNS: if ANY returned address is internal the whole host is blocked (mixed answers)', async () => {
  ssrf.setTestOverrides({ resolver: fakeDns({ 'mixed.example.com': ['93.184.216.34', '192.168.1.1'], 'mixed6.example.com': ['2606:4700:4700::1111', 'fd00::1'] }) });
  await rejects(assertSafeUrl('http://mixed.example.com/'), 'BLOCKED_ADDRESS');
  await rejects(assertSafeUrl('http://mixed6.example.com/'), 'BLOCKED_ADDRESS');
});

test('DNS: public answers pass; unresolvable hosts fail with DNS_FAILED', async () => {
  ssrf.setTestOverrides({ resolver: fakeDns({ 'good.example.com': ['93.184.216.34'] }) });
  assert.ok(await assertSafeUrl('https://good.example.com/'));
  await rejects(assertSafeUrl('http://nxdomain.example.com/'), 'DNS_FAILED');
  ssrf.setTestOverrides({ resolver: async () => [] });
  await rejects(assertSafeUrl('http://empty.example.com/'), 'DNS_FAILED');
});

test('DNS rebinding: the host is resolved once and the connection goes to the validated address', async () => {
  // First answer: an allowed address (our local test server). Second answer (what a rebinding
  // attacker would serve on a later lookup): an unreachable address. With pinning, the second answer is
  // never used - the request succeeds and the resolver is asked exactly once.
  let calls = 0;
  ssrf.setTestOverrides({
    allowAddresses: ['127.0.0.1'],
    resolver: async () => {
      calls++;
      return [{ address: calls === 1 ? '127.0.0.1' : '10.255.255.1', family: 4 }];
    },
  });
  const res = await safeFetch(`http://rebind.example.com:${port}/ok`, { timeoutMs: 3000 });
  assert.equal(res.status, 200);
  assert.equal(calls, 1);
});

test('DNS rebinding: a public first answer is pinned; a later private answer is never used', async () => {
  let calls = 0;
  const before = hits;
  ssrf.setTestOverrides({
    resolver: async () => {
      calls++;
      return [{ address: calls === 1 ? '203.0.114.1' : '127.0.0.1', family: 4 }]; // 203.0.114.1 is public space
    },
  });
  // The connection goes to 203.0.114.1 (nothing useful there -> timeout/failure), never to 127.0.0.1.
  await assert.rejects(safeFetch(`http://rebind2.example.com:${port}/ok`, { timeoutMs: 800 }), ssrf.SsrfError);
  assert.equal(calls, 1);
  assert.equal(hits, before, 'the local server must not have been contacted');
});

// ---------------------------------------------------------------------------------------------
test('safeFetch: fetches an allowed URL and follows a relative redirect', async () => {
  allowLocal();
  const res = await safeFetch(`http://127.0.0.1:${port}/redirect-relative`, { bodyMode: 'buffer' });
  assert.equal(res.status, 200);
  assert.equal(res.redirects, 1);
  assert.equal(res.body.toString(), 'hello');
});

test('safeFetch: blocks direct requests to loopback by default', async () => {
  const before = hits;
  await rejects(safeFetch(`http://127.0.0.1:${port}/ok`), 'BLOCKED_ADDRESS');
  await rejects(safeFetch(`http://localhost:${port}/ok`), 'BLOCKED_ADDRESS');
  await rejects(safeFetch(`http://[::1]:${port}/ok`), 'BLOCKED_ADDRESS');
  assert.equal(hits, before, 'no request may reach the server');
});

test('safeFetch: every redirect destination is validated', async () => {
  ssrf.setTestOverrides({ allowAddresses: ['127.0.0.1'], resolver: fakeDns({ 'start.example.com': ['127.0.0.1'], 'evil.test': ['10.0.0.9'] }) });
  const start = (p) => `http://start.example.com:${port}${p}`;
  await rejects(safeFetch(start('/redirect-metadata')), 'BLOCKED_ADDRESS'); // -> 169.254.169.254
  await rejects(safeFetch(start('/redirect-localhost')), 'BLOCKED_ADDRESS'); // -> localhost
  await rejects(safeFetch(start('/redirect-file')), 'UNSAFE_PROTOCOL'); //      -> file://
  await rejects(safeFetch(start('/redirect-private-dns')), 'BLOCKED_ADDRESS'); // -> name resolving to 10.0.0.9
  await rejects(safeFetch(start('/redirect-garbage')), 'BAD_REDIRECT');
});

test('safeFetch: redirect loops stop at the redirect limit', async () => {
  allowLocal();
  await rejects(safeFetch(`http://127.0.0.1:${port}/redirect-loop`, { maxRedirects: 3 }), 'TOO_MANY_REDIRECTS');
  const before = hits;
  await rejects(safeFetch(`http://127.0.0.1:${port}/redirect-loop`, { maxRedirects: 0 }), 'TOO_MANY_REDIRECTS');
  assert.equal(hits - before, 1);
});

test('safeFetch: a server that never answers times out on schedule', async () => {
  allowLocal();
  const started = Date.now();
  await rejects(safeFetch(`http://127.0.0.1:${port}/hang`, { timeoutMs: 400 }), 'TIMEOUT');
  const took = Date.now() - started;
  assert.ok(took >= 350 && took < 2000, `took ${took} ms`);
});

test('safeFetch: the timeout also covers a slow DNS lookup', async () => {
  ssrf.setTestOverrides({ resolver: () => new Promise(() => {}) }); // never resolves
  await rejects(safeFetch('http://slow-dns.example.com/', { timeoutMs: 300 }), 'TIMEOUT');
});

test('safeFetch: response size limit - declared Content-Length', async () => {
  allowLocal();
  await rejects(safeFetch(`http://127.0.0.1:${port}/big-declared`, { bodyMode: 'buffer', maxBytes: 1024, timeoutMs: 3000 }), 'TOO_LARGE');
});

test('safeFetch: response size limit - endless chunked stream with no Content-Length', async () => {
  allowLocal();
  const started = Date.now();
  await rejects(safeFetch(`http://127.0.0.1:${port}/big-chunked`, { bodyMode: 'buffer', maxBytes: 256 * 1024, timeoutMs: 5000 }), 'TOO_LARGE');
  assert.ok(Date.now() - started < 4000);
});

test('safeFetch: bodies under the limit are returned; discard mode never reads the body', async () => {
  allowLocal();
  const small = await safeFetch(`http://127.0.0.1:${port}/ok`, { bodyMode: 'buffer', maxBytes: 1024 });
  assert.equal(small.body.toString(), 'hello');
  // An endless 64 KiB-chunk stream still returns promptly in discard mode (status only).
  const started = Date.now();
  const res = await safeFetch(`http://127.0.0.1:${port}/big-chunked`, { timeoutMs: 3000 });
  assert.equal(res.status, 200);
  assert.equal(res.body, undefined);
  assert.ok(Date.now() - started < 2000);
});

// ---------------------------------------------------------------------------------------------
test('probe (health checker): unsafe targets are reported down with a safe message and are never requested', async () => {
  const before = hits;
  for (const url of [`http://127.0.0.1:${port}/ok`, 'http://169.254.169.254/', 'file:///etc/passwd', `http://localhost:${port}/ok`]) {
    const r = await probe(url);
    assert.equal(r.ok, false, url);
    assert.equal(r.statusCode, null);
    assert.match(r.error, /blocked|Only http|not valid/i, url);
    assert.doesNotMatch(r.error, /127\.0\.0\.1|169\.254|ECONN|errno|passwd|localhost/, 'no internal detail in the message');
  }
  assert.equal(hits, before);
});

test('probe (health checker): error messages never leak raw network errors', async () => {
  allowLocal();
  const refused = await probe('http://127.0.0.1:1/');
  assert.equal(refused.ok, false);
  assert.equal(refused.error, ssrf.MESSAGES.CONNECTION_REFUSED);
  const ok = await probe(`http://127.0.0.1:${port}/ok`);
  assert.equal(ok.ok, true);
  assert.equal(ok.statusCode, 200);
  const missing = await probe(`http://127.0.0.1:${port}/missing`);
  assert.equal(missing.ok, false);
  assert.equal(missing.statusCode, 404);
});

test('test overrides cannot be used in production', () => {
  const original = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    assert.throws(() => ssrf.setTestOverrides({ allowAddresses: ['127.0.0.1'] }), /disabled in production/);
  } finally {
    process.env.NODE_ENV = original;
  }
});
