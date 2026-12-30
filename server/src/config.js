// Central place for configuration. Everything can be overridden with environment variables.
const isProduction = process.env.NODE_ENV === 'production';

const toInt = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};

const authDisabled = process.env.AUTH_DISABLED === 'true';
const authUser = process.env.BASIC_AUTH_USER || '';
const authPassword = process.env.BASIC_AUTH_PASSWORD || '';

module.exports = {
  isProduction,
  port: toInt(process.env.PORT, 5000), // Render injects PORT (10000 by default)
  // In production the connection string MUST come from the environment (e.g. a MongoDB Atlas URI).
  // The localhost fallback is for local development only.
  mongoUri: process.env.MONGO_URI || (isProduction ? '' : 'mongodb://127.0.0.1:27017/it_monitor'),
  // Atlas M0 allows 500 connections in total; a small pool is plenty for this app.
  mongoMaxPoolSize: toInt(process.env.MONGO_MAX_POOL_SIZE, 10),
  mongoServerSelectionTimeoutMs: toInt(process.env.MONGO_SERVER_SELECTION_TIMEOUT_MS, 8000),

  // ---- Basic Authentication (credentials only ever come from the environment) ----
  authDisabled, // explicit opt-out for local development; refused in production by validateConfig()
  auth: authUser && authPassword ? { username: authUser, password: authPassword } : null,
  minPasswordLength: 12, // enforced in production

  // Browsers talk to the API through the same origin (Vite proxy / nginx / Render rewrite), so
  // CORS stays OFF unless an origin is listed here (comma separated).
  corsOrigins: (process.env.CORS_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean),

  // How often CPU/RAM/disk are sampled for the history chart (milliseconds).
  metricsIntervalMs: toInt(process.env.METRICS_INTERVAL_MS, 5000),
  // How many samples to keep in memory (120 samples x 5 s = 10 minutes).
  metricsHistorySize: toInt(process.env.METRICS_HISTORY_SIZE, 120),
  // How often registered services are health-checked (milliseconds).
  healthCheckIntervalMs: toInt(process.env.HEALTH_CHECK_INTERVAL_MS, 30000),
  // A health check is treated as failed if there is no response within this time (redirects included).
  healthCheckTimeoutMs: toInt(process.env.HEALTH_CHECK_TIMEOUT_MS, 5000),
  healthCheckMaxRedirects: toInt(process.env.HEALTH_CHECK_MAX_REDIRECTS, 3),
  // Upper bound for any response body the server reads on behalf of a user-supplied URL.
  maxResponseBytes: toInt(process.env.MAX_RESPONSE_BYTES, 1024 * 1024),
  // How many recent check results are kept per service (used for the uptime %).
  checkHistoryLimit: 50,
};

/** Throws a readable error if the environment is unsafe or incomplete. Called once at startup. */
module.exports.validateConfig = function validateConfig(cfg = module.exports) {
  const problems = [];
  if (cfg.authDisabled && cfg.isProduction) problems.push('AUTH_DISABLED=true is not allowed when NODE_ENV=production');
  if (!cfg.authDisabled) {
    if (!cfg.auth) problems.push('BASIC_AUTH_USER and BASIC_AUTH_PASSWORD must both be set');
    else if (cfg.isProduction && cfg.auth.password.length < cfg.minPasswordLength) {
      problems.push(`BASIC_AUTH_PASSWORD must be at least ${cfg.minPasswordLength} characters in production`);
    }
  }
  if (!cfg.mongoUri) problems.push('MONGO_URI must be set');
  if (problems.length) throw new Error(`Invalid configuration:\n - ${problems.join('\n - ')}`);
};
