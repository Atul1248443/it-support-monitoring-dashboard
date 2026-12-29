const mongoose = require('mongoose');
const config = require('./config');
const { createApp } = require('./app');
const metrics = require('./systemMetrics');
const { Service } = require('./models');
const { startChecking, stopChecking } = require('./healthChecker');

/** On a brand-new database, add one example service so the dashboard is not empty. */
async function seedDefaultService() {
  if ((await Service.countDocuments()) > 0) return;
  await Service.create({
    name: 'IT Monitor API (self check)',
    url: `http://127.0.0.1:${config.port}/api/health`,
  });
  console.log('Seeded default service: IT Monitor API (self check)');
}

async function main() {
  // Retry for a while so the API can start before MongoDB is ready (e.g. docker compose).
  for (let attempt = 1; ; attempt++) {
    try {
      await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 5000 });
      break;
    } catch (err) {
      if (attempt >= 10) throw err;
      console.log(`MongoDB not reachable (attempt ${attempt}/10): ${err.message}. Retrying in 3 s...`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  console.log('Connected to MongoDB');

  const server = createApp().listen(config.port, async () => {
    console.log(`API listening on port ${config.port}`);
    await seedDefaultService();
    metrics.startSampling();
    startChecking();
  });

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
  console.error('Fatal error:', err);
  process.exit(1);
});
