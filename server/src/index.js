const mongoose = require('mongoose');
const config = require('./config');
const { createApp } = require('./app');
const metrics = require('./systemMetrics');
const { Service } = require('./models');
const { startChecking, stopChecking } = require('./healthChecker');

const SELF_CHECK_NAME = 'IT Monitor API (self check)';

/** Remove credentials from anything we log (connection strings can appear inside driver errors). */
function redact(text) {
  return String(text).replace(/(mongodb(?:\+srv)?:\/\/)[^@\s/]+@/gi, '$1<redacted>@');
}

/** On a brand-new database, add one example service so the dashboard is not empty. */
async function seedDefaultService() {
  // Services created by an older version of this app point at 127.0.0.1; flag them as the built-in
  // self check (the only service allowed to use loopback) instead of leaving them blocked.
  await Service.updateMany(
    { name: SELF_CHECK_NAME, url: /^http:\/\/127\.0\.0\.1:\d+\/api\/health$/, selfCheck: { $ne: true } },
    { $set: { selfCheck: true } }
  );
  if ((await Service.countDocuments()) > 0) return;
  await Service.create({
    name: SELF_CHECK_NAME,
    url: `http://127.0.0.1:${config.port}/api/health`,
    selfCheck: true,
  });
  console.log(`Seeded default service: ${SELF_CHECK_NAME}`);
}

async function connectWithRetry() {
  // Retry for a while: Atlas / Docker may need a moment, and Render may start us before it is reachable.
  for (let attempt = 1; ; attempt++) {
    try {
      await mongoose.connect(config.mongoUri, {
        serverSelectionTimeoutMS: config.mongoServerSelectionTimeoutMs,
        maxPoolSize: config.mongoMaxPoolSize,
      });
      return;
    } catch (err) {
      if (attempt >= 10) throw err;
      console.log(`MongoDB not reachable (attempt ${attempt}/10): ${redact(err.message)}. Retrying in 3 s...`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

async function main() {
  config.validateConfig(); // refuses to start without credentials / MONGO_URI (fail closed)

  mongoose.connection.on('error', (err) => console.error('MongoDB error:', redact(err.message)));
  mongoose.connection.on('disconnected', () => console.warn('MongoDB disconnected (the driver will try to reconnect)'));
  mongoose.connection.on('reconnected', () => console.log('MongoDB reconnected'));

  // Start listening first so Render sees an open port immediately; /api/health reports "degraded"
  // (503) until the database connection is up.
  const server = createApp().listen(config.port, () => console.log(`API listening on port ${config.port}`));

  await connectWithRetry();
  console.log('Connected to MongoDB');
  await seedDefaultService();
  metrics.startSampling();
  startChecking();

  const shutdown = async () => {
    console.log('Shutting down...');
    stopChecking();
    metrics.stopSampling();
    server.close();
    await mongoose.disconnect();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Fatal error:', redact(err.stack || err.message));
  process.exit(1);
});
