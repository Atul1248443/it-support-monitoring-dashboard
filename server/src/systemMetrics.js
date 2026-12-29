const os = require('os');
const fs = require('fs');
const path = require('path');
const config = require('./config');

// CPU usage has to be calculated from two snapshots of the cumulative CPU times,
// so we remember the previous snapshot between calls.
let previousCpu = readCpuTimes();

function readCpuTimes() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    for (const value of Object.values(cpu.times)) total += value;
    idle += cpu.times.idle;
  }
  return { idle, total };
}

/** CPU usage in percent since the previous call (0-100). */
function sampleCpuPercent() {
  const current = readCpuTimes();
  const idleDelta = current.idle - previousCpu.idle;
  const totalDelta = current.total - previousCpu.total;
  previousCpu = current;
  if (totalDelta <= 0) return 0;
  return round((1 - idleDelta / totalDelta) * 100);
}

function memoryUsage() {
  const total = os.totalmem();
  const free = os.freemem();
  const used = total - free;
  return { totalBytes: total, usedBytes: used, percent: round((used / total) * 100) };
}

/** Disk usage of the drive/filesystem the API process is running on. */
async function diskUsage() {
  const root = path.parse(process.cwd()).root; // "/" on Linux, "C:\" on Windows
  try {
    const stats = await fs.promises.statfs(root);
    const total = stats.blocks * stats.bsize;
    const free = stats.bavail * stats.bsize;
    const used = total - free;
    return {
      mount: root,
      totalBytes: total,
      usedBytes: used,
      percent: total > 0 ? round((used / total) * 100) : 0,
    };
  } catch {
    // statfs is unavailable on very old Node versions or restricted environments.
    return { mount: root, totalBytes: null, usedBytes: null, percent: null };
  }
}

/** One full snapshot of the host's health. */
async function takeSnapshot() {
  return {
    timestamp: new Date().toISOString(),
    cpu: { percent: sampleCpuPercent(), cores: os.cpus().length },
    memory: memoryUsage(),
    disk: await diskUsage(),
    system: {
      hostname: os.hostname(),
      platform: `${os.type()} ${os.release()}`,
      uptimeSeconds: Math.round(os.uptime()),
      // loadavg is always [0,0,0] on Windows
      loadAverage: os.loadavg().map(round),
    },
  };
}

// ---- in-memory history for the dashboard chart ----
const history = [];
let latest = null;
let timer = null;

async function collect() {
  latest = await takeSnapshot();
  history.push({
    timestamp: latest.timestamp,
    cpu: latest.cpu.percent,
    memory: latest.memory.percent,
    disk: latest.disk.percent,
  });
  while (history.length > config.metricsHistorySize) history.shift();
  return latest;
}

function startSampling() {
  if (timer) return;
  collect();
  timer = setInterval(collect, config.metricsIntervalMs);
  timer.unref();
}

function stopSampling() {
  clearInterval(timer);
  timer = null;
}

async function getLatest() {
  return latest || collect();
}

function getHistory() {
  return history.slice();
}

function round(n) {
  return Math.round(n * 10) / 10;
}

module.exports = { startSampling, stopSampling, getLatest, getHistory, takeSnapshot };
