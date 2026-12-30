// Thin wrapper around fetch for the REST API. Throws an Error with the server's message on failure.
async function request(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (response.status === 401) {
    // The browser shows its own sign-in prompt for Basic Authentication; this only runs if it was cancelled.
    throw new Error('Authentication required - reload the page and sign in');
  }
  if (response.status === 204) return null;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const details = body.details ? `: ${body.details.join(', ')}` : '';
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
