import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { formatBytes, formatDuration, formatTime } from './format.js';
import MetricCard from './components/MetricCard.jsx';
import ServicesPanel from './components/ServicesPanel.jsx';
import IncidentsPanel from './components/IncidentsPanel.jsx';

const REFRESH_MS = 5000;

export default function App() {
  const [metrics, setMetrics] = useState(null);
  const [history, setHistory] = useState([]);
  const [services, setServices] = useState([]);
  const [incidents, setIncidents] = useState([]);
  const [error, setError] = useState('');
  const [online, setOnline] = useState(null); // null = first load still in progress

  const loadServices = useCallback(async () => setServices(await api.getServices()), []);
  const loadIncidents = useCallback(async () => setIncidents(await api.getIncidents()), []);

  const refresh = useCallback(async () => {
    try {
      const [m, h, s, i] = await Promise.all([
        api.getMetrics(),
        api.getMetricsHistory(),
        api.getServices(),
        api.getIncidents(),
      ]);
      setMetrics(m);
      setHistory(h);
      setServices(s);
      setIncidents(i);
      setOnline(true);
    } catch {
      setOnline(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const down = services.filter((s) => s.status === 'down').length;
  const openIncidents = incidents.filter((i) => i.status !== 'resolved').length;

  return (
    <div className="app">
      <header className="topbar">
        <div>
          <h1>IT Support &amp; System Monitoring</h1>
          <p className="muted">
            {metrics ? `${metrics.system.hostname} · ${metrics.system.platform} · ${metrics.cpu.cores} CPU cores` : 'Connecting…'}
          </p>
        </div>
        <div className="summary">
          <span className={`pill ${online === false ? 'pill-bad' : online ? 'pill-ok' : 'pill-warn'}`}>
            {online === null ? 'Connecting…' : online ? 'API connected' : 'API unreachable'}
          </span>
          {online !== null && (
            <>
              <span className={`pill ${down ? 'pill-bad' : 'pill-ok'}`}>{down ? `${down} service(s) down` : 'All services up'}</span>
              <span className={`pill ${openIncidents ? 'pill-warn' : 'pill-ok'}`}>{openIncidents} open incident(s)</span>
            </>
          )}
        </div>
      </header>

      {error && (
        <div className="alert" role="alert">
          {error}
          <button className="link" onClick={() => setError('')}>dismiss</button>
        </div>
      )}

      {online === false && !metrics && (
        <div className="alert" role="alert">Cannot reach the API. Make sure the server is running.</div>
      )}

      {metrics && (
        <>
          <div className="grid metrics">
            <MetricCard
              title="CPU"
              percent={metrics.cpu.percent}
              detail={`${metrics.cpu.cores} cores · load avg ${metrics.system.loadAverage.join(' / ')}`}
              history={history.map((h) => h.cpu)}
            />
            <MetricCard
              title="Memory"
              percent={metrics.memory.percent}
              detail={`${formatBytes(metrics.memory.usedBytes)} of ${formatBytes(metrics.memory.totalBytes)}`}
              history={history.map((h) => h.memory)}
            />
            <MetricCard
              title="Disk"
              percent={metrics.disk.percent}
              detail={
                metrics.disk.totalBytes == null
                  ? 'Disk information unavailable'
                  : `${formatBytes(metrics.disk.usedBytes)} of ${formatBytes(metrics.disk.totalBytes)} (${metrics.disk.mount})`
              }
              history={history.map((h) => h.disk)}
            />
          </div>
          <p className="muted small footnote">
            Host uptime {formatDuration(metrics.system.uptimeSeconds)} · last sample {formatTime(metrics.timestamp)} · refreshes every {REFRESH_MS / 1000}s
          </p>
        </>
      )}

      <div className="grid panels">
        <ServicesPanel services={services} onChange={loadServices} onError={setError} />
        <IncidentsPanel incidents={incidents} onChange={loadIncidents} onError={setError} />
      </div>
    </div>
  );
}
