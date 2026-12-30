// Thin wrapper around fetch for the REST API. Throws an Error with a readable message on failure.
//
// Requests use the relative path "/api/..." on purpose. In production the Render Static Site
// forwards /api/* to the backend (a rewrite rule, see render.yaml / README), so the browser only
// ever talks to ONE origin. That keeps the browser's native Basic Authentication prompt working
// (browsers do not show it for cross-origin requests) and needs no CORS and no backend URL or
// secret in the frontend.
const API_BASE = '/api';

async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
  } catch {
    // fetch() only rejects when no HTTP response arrived at all (offline, DNS, blocked, aborted).
    throw new Error('Cannot reach the server. Check your connection and try again.');
  }

  if (response.status === 401) {
    // The browser shows its own sign-in prompt for Basic Authentication; this only runs if it was cancelled.
    throw new Error('Authentication required - reload the page and sign in');
  }
  // A free Render API sleeps after 15 minutes idle; while it wakes, Render's edge answers 502/503/504.
  if (response.status === 502 || response.status === 503 || response.status === 504) {
    throw new Error('The API is starting up (free hosting sleeps when idle). Wait about a minute and try again.');
  }
  if (response.status === 204) return null;

  const isJson = (response.headers.get('content-type') || '').includes('application/json');
  if (!isJson) {
    // Typically the static site answering /api/* with index.html because the rewrite rule is missing or wrong.
    throw new Error('The /api route is not connected to the backend (check the Static Site rewrite rule).');
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const details = Array.isArray(body.details) ? `: ${body.details.join(', ')}` : '';
    throw new Error((body.error || `Request failed (${response.status})`) + details);
  }
  return body;
}

export const api = {
  getMetrics: () => request('/metrics'),
  getMetricsHistory: () => request('/metrics/history'),
  getServices: () => request('/services'),
  addService: (data) => request('/services', { method: 'POST', body: JSON.stringify(data) }),
  checkService: (id) => request(`/services/${id}/check`, { method: 'POST' }),
  deleteService: (id) => request(`/services/${id}`, { method: 'DELETE' }),
  getIncidents: () => request('/incidents'),
  addIncident: (data) => request('/incidents', { method: 'POST', body: JSON.stringify(data) }),
  updateIncident: (id, data) => request(`/incidents/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteIncident: (id) => request(`/incidents/${id}`, { method: 'DELETE' }),
};
