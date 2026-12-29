import { useState } from 'react';
import { api } from '../api.js';
import { formatTime } from '../format.js';

export default function ServicesPanel({ services, onChange, onError }) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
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

  const add = (e) => {
    e.preventDefault();
    run(async () => {
      await api.addService({ name, url });
      setName('');
      setUrl('');
    });
  };

  return (
    <section className="card" aria-label="Service health">
      <h2>Service health</h2>
      {services.length === 0 && <p className="muted">No services yet. Add an HTTP address to monitor.</p>}
      <ul className="list">
        {services.map((s) => (
          <li key={s.id} className="row">
            <span className={`dot dot-${s.status}`} title={s.status} aria-hidden="true" />
            <div className="grow">
              <strong>{s.name}</strong>
              <div className="muted small url">{s.url}</div>
              <div className="muted small">
                <span className={`badge badge-${s.status}`}>{s.status.toUpperCase()}</span>{' '}
                {s.uptimePercent != null && <>uptime {s.uptimePercent}% · </>}
                {s.lastResponseTimeMs != null && <>{s.lastResponseTimeMs} ms · </>}
                checked {formatTime(s.lastCheckedAt)}
              </div>
            </div>
            <div className="actions">
              <button className="btn" disabled={busy} onClick={() => run(() => api.checkService(s.id))}>
                Check now
              </button>
              <button
                className="btn btn-danger"
                disabled={busy}
                aria-label={`Remove ${s.name}`}
                onClick={() => run(() => api.deleteService(s.id))}
              >
                Remove
              </button>
            </div>
          </li>
        ))}
      </ul>

      <form className="form" onSubmit={add}>
        <input
          aria-label="Service name"
          placeholder="Name (e.g. Company website)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={80}
        />
        <input
          aria-label="Service URL"
          type="url"
          placeholder="https://example.com/health"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          required
        />
        <button className="btn btn-primary" disabled={busy}>Add service</button>
      </form>
    </section>
  );
}
