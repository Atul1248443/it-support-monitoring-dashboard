// Central place for configuration. Everything can be overridden with environment variables.
module.exports = {
  port: Number(process.env.PORT) || 5000,
  mongoUri: process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/it_monitor',
  // How often CPU/RAM/disk are sampled for the history chart (milliseconds).
  metricsIntervalMs: Number(process.env.METRICS_INTERVAL_MS) || 5000,
  // How many samples to keep in memory (120 samples x 5 s = 10 minutes).
  metricsHistorySize: Number(process.env.METRICS_HISTORY_SIZE) || 120,
  // How often registered services are health-checked (milliseconds).
  healthCheckIntervalMs: Number(process.env.HEALTH_CHECK_INTERVAL_MS) || 30000,
  // A health check is treated as failed if there is no response within this time.
  healthCheckTimeoutMs: Number(process.env.HEALTH_CHECK_TIMEOUT_MS) || 5000,
  // How many recent check results are kept per service (used for the uptime %).
  checkHistoryLimit: 50,
};
