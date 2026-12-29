const config = require('./config');
const { Service } = require('./models');

/** Perform one HTTP GET against the service URL and describe the result. */
async function probe(url) {
  const started = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.healthCheckTimeoutMs);
  try {
    const response = await fetch(url, { method: 'GET', signal: controller.signal, redirect: 'follow' });
    return {
      ok: response.status >= 200 && response.status < 400,
      statusCode: response.status,
      responseTimeMs: Date.now() - started,
      error: null,
      checkedAt: new Date(),
    };
  } catch (err) {
    const message = err.name === 'AbortError' ? `Timed out after ${config.healthCheckTimeoutMs} ms` : err.cause?.code || err.message;
    return { ok: false, statusCode: null, responseTimeMs: null, error: message, checkedAt: new Date() };
  } finally {
    clearTimeout(timeout);
  }
}

/** Check one service document and save the result on it. */
async function checkService(service) {
  const result = await probe(service.url);
  service.status = result.ok ? 'up' : 'down';
  service.lastCheckedAt = result.checkedAt;
  service.lastResponseTimeMs = result.responseTimeMs;
  service.history.push(result);
  if (service.history.length > config.checkHistoryLimit) {
    service.history = service.history.slice(-config.checkHistoryLimit);
  }
  await service.save();
  return result;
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
