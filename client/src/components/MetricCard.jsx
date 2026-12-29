import { levelFor } from '../format.js';

/** Small inline SVG line chart for a series of 0-100 values. */
function Sparkline({ values }) {
  if (values.length < 2) return <div className="spark spark-empty">collecting data…</div>;
  const width = 200;
  const height = 40;
  const step = width / (values.length - 1);
  const points = values
    .map((v, i) => `${(i * step).toFixed(1)},${(height - (Math.min(v ?? 0, 100) / 100) * height).toFixed(1)}`)
    .join(' ');
  return (
    <svg className="spark" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label="Recent trend">
      <polyline points={points} fill="none" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export default function MetricCard({ title, percent, detail, history }) {
  const level = levelFor(percent);
  return (
    <section className={`card metric level-${level}`} aria-label={title}>
      <h2>{title}</h2>
      <div className="metric-value">{percent == null ? 'n/a' : `${percent}%`}</div>
      <div
        className="bar"
        role="progressbar"
        aria-valuenow={percent ?? 0}
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <div className="bar-fill" style={{ width: `${percent ?? 0}%` }} />
      </div>
      <p className="muted">{detail}</p>
      <Sparkline values={history} />
    </section>
  );
}
