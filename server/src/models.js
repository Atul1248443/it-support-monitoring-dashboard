const mongoose = require('mongoose');
const { parseSafeUrl } = require('./ssrf');

// ---------- Monitored service ----------
const checkResultSchema = new mongoose.Schema(
  {
    ok: { type: Boolean, required: true },
    statusCode: { type: Number, default: null },
    responseTimeMs: { type: Number, default: null },
    error: { type: String, default: null },
    checkedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const serviceSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    url: {
      type: String,
      required: true,
      trim: true,
      validate: {
        // Syntax-level SSRF checks (scheme, credentials, localhost, private IP literals). DNS is
        // checked separately, right before every outbound request.
        validator(value) {
          if (this.selfCheck) return true; // server-created self check (loopback by design)
          try {
            parseSafeUrl(value);
            return true;
          } catch {
            return false;
          }
        },
        message: 'url must be a valid, public http:// or https:// address',
      },
    },
    // Set only by server code (never from the API): marks the built-in check of this API itself.
    selfCheck: { type: Boolean, default: false },
    // Latest status: "up", "down" or "unknown" (not checked yet)
    status: { type: String, enum: ['up', 'down', 'unknown'], default: 'unknown' },
    lastCheckedAt: { type: Date, default: null },
    lastResponseTimeMs: { type: Number, default: null },
    history: { type: [checkResultSchema], default: [] },
  },
  { timestamps: true }
);

// Uptime % over the retained check history (null until the first check has run).
serviceSchema.virtual('uptimePercent').get(function () {
  if (!this.history.length) return null;
  const ok = this.history.filter((c) => c.ok).length;
  return Math.round((ok / this.history.length) * 1000) / 10;
});

serviceSchema.set('toJSON', {
  virtuals: true,
  versionKey: false,
  transform: (_doc, ret) => {
    ret.id = ret._id;
    delete ret._id;
    delete ret.__v;
    delete ret.history; // keep list responses small; only the last result is useful here
    return ret;
  },
});

// ---------- Incident ----------
const incidentSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, trim: true, default: '', maxlength: 2000 },
    severity: { type: String, enum: ['low', 'medium', 'high', 'critical'], default: 'medium' },
    status: { type: String, enum: ['open', 'investigating', 'resolved'], default: 'open' },
    // Optional free-text name of the affected system/service
    affectedSystem: { type: String, trim: true, default: '', maxlength: 80 },
    resolvedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

incidentSchema.set('toJSON', {
  versionKey: false,
  transform: (_doc, ret) => {
    ret.id = ret._id;
    delete ret._id;
    return ret;
  },
});

module.exports = {
  Service: mongoose.model('Service', serviceSchema),
  Incident: mongoose.model('Incident', incidentSchema),
};
