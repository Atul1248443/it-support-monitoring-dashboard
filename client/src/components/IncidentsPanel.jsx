import { useState } from 'react';
import { api } from '../api.js';
import { formatTime } from '../format.js';

const SEVERITIES = ['low', 'medium', 'high', 'critical'];
const STATUSES = ['open', 'investigating', 'resolved'];

export default function IncidentsPanel({ incidents, onChange, onError }) {
  const [form, setForm] = useState({ title: '', description: '', severity: 'medium', affectedSystem: '' });
  const [filter, setFilter] = useState('active'); // active | all | resolved
  const [busy, setBusy] = useState(false);

  async function run(action) {
    setBusy(true);
    try {
      await action();
      await onChange();
    } catch (err) {
      onError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });

  const create = (e) => {
    e.preventDefault();
    run(async () => {
      await api.addIncident(form);
      setForm({ title: '', description: '', severity: 'medium', affectedSystem: '' });
    });
  };

  const visible = incidents.filter((i) =>
    filter === 'all' ? true : filter === 'resolved' ? i.status === 'resolved' : i.status !== 'resolved'
  );
  const openCount = incidents.filter((i) => i.status !== 'resolved').length;

  return (
    <section className="card" aria-label="Incidents">
      <div className="card-head">
        <h2>
          Incidents <span className="count">{openCount} open</span>
        </h2>
        <select aria-label="Filter incidents" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="active">Open &amp; investigating</option>
          <option value="resolved">Resolved</option>
          <option value="all">All</option>
        </select>
      </div>

      <form className="form" onSubmit={create}>
        <input aria-label="Incident title" placeholder="What is the issue?" value={form.title} onChange={set('title')} required maxLength={120} />
        <input aria-label="Affected system" placeholder="Affected system (optional)" value={form.affectedSystem} onChange={set('affectedSystem')} maxLength={80} />
        <select aria-label="Severity" value={form.severity} onChange={set('severity')}>
          {SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <textarea aria-label="Description" placeholder="Details (optional)" rows={2} value={form.description} onChange={set('description')} maxLength={2000} />
        <button className="btn btn-primary" disabled={busy}>Log incident</button>
      </form>

      {visible.length === 0 && <p className="muted">No incidents to show.</p>}
      <ul className="list">
        {visible.map((i) => (
          <li key={i.id} className="row incident">
            <span className={`badge sev-${i.severity}`}>{i.severity}</span>
            <div className="grow">
              <strong>{i.title}</strong>
              {i.description && <div className="small">{i.description}</div>}
              <div className="muted small">
                {i.affectedSystem && <>{i.affectedSystem} · </>}
                opened {formatTime(i.createdAt)}
                {i.resolvedAt && <> · resolved {formatTime(i.resolvedAt)}</>}
              </div>
            </div>
            <div className="actions">
              <select
                aria-label={`Status of ${i.title}`}
                value={i.status}
                disabled={busy}
                onChange={(e) => run(() => api.updateIncident(i.id, { status: e.target.value }))}
              >
                {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <button className="btn btn-danger" disabled={busy} aria-label={`Delete ${i.title}`} onClick={() => run(() => api.deleteIncident(i.id))}>
                Delete
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
