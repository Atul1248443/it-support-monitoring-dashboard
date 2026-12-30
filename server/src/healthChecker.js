const http = require('node:http');
const config = require('./config');
const { Service } = require('./models');
const { safeFetch, SsrfError } = require('./ssrf');

const result = (fields) => ({
  ok: false,
  statusCode: null,
  responseTimeMs: null,
  error: null,
  checkedAt: new Date(),
  ...fields,
});

/**
 * Perform one HTTP GET against a user-supplied URL and describe the result.
 * All outbound requests go through safeFetch (SSRF protection, redirect validation, timeout).
 * Error text stored on the service is a fixed, safe message - never raw network error details.
 */
async function probe(url) {
  const started = Date.now();
  try {
    const response = await safeFetch(url, {
      timeoutMs: config.healthCheckTimeoutMs,
      maxRedirects: config.healthCheckMaxRedirects,
      maxBytes: config.maxResponseBytes,
      bodyMode: 'discard',
    });
    return result({
      ok: response.status >= 200 && response.status < 400,
      statusCode: response.status,
      responseTimeMs: Date.now() - started,
    });
  } catch (err) {
    return result({ error: err instanceof SsrfError ? err.message : 'The check failed' });
  }
}

/**
 * The built-in "self check" service monitors this very API. It is the one place that is allowed
 * to talk to loopback, so it does NOT use the stored URL: it always requests this server's own
 * /api/health on the port we are listening on. Only server code can set `selfCheck`.
 */
function probeSelf() {
  const started = Date.now();
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port: config.port, path: '/api/health', timeout: config.healthCheckTimeoutMs },
      (res) => {
        res.resume();
        resolve(result({ ok: res.statusCode >= 200 && res.statusCode < 400, statusCode: res.statusCode, responseTimeMs: Date.now() - started }));
      }
    );
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(result({ error: 'The check failed' })));
  });
}

/** Check one service document and save the result on it. */
async function checkService(service) {
  const outcome = service.selfCheck ? await probeSelf() : await probe(service.url);
  service.status = outcome.ok ? 'up' : 'down';
  service.lastCheckedAt = outcome.checkedAt;
  service.lastResponseTimeMs = outcome.responseTimeMs;
  service.history.push(outcome);
  if (service.history.length > config.checkHistoryLimit) {
    service.history = service.history.slice(-config.checkHistoryLimit);
  }
  // validateModifiedOnly: a URL stored before the SSRF rules existed must still get its result recorded
  // (as "down") instead of failing validation on every round.
  await service.save({ validateModifiedOnly: true });
  return outcome;
}

async function checkAllServices() {
  const services = await Service.find();
  // Checks run in parallel; one slow service does not delay the others.
  await Promise.allSettled(services.map((s) => checkService(s)));
}

let timer = null;
let running = false;

function startChecking() {
  if (timer) return;
  const tick = async () => {
    if (running) return; // never overlap two rounds
    running = true;
    try {
      await checkAllServices();
    } catch (err) {
      console.error('Health check round failed:', err.message);
    } finally {
      running = false;
    }
  };
  setTimeout(tick, 2000).unref(); // first round shortly after startup
  timer = setInterval(tick, config.healthCheckIntervalMs);
  timer.unref();
}

function stopChecking() {
  clearInterval(timer);
  timer = null;
}

module.exports = { probe, checkService, checkAllServices, startChecking, stopChecking };
