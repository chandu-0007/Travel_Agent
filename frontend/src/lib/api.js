const ACCESS_KEY = 'wanderai_access_token';
const REFRESH_KEY = 'wanderai_refresh_token';

export function getToken() {
  try {
    return localStorage.getItem(ACCESS_KEY) || '';
  } catch {
    return '';
  }
}

export function clearSession() {
  try {
    localStorage.removeItem(ACCESS_KEY);
    localStorage.removeItem(REFRESH_KEY);
  } catch {}
}

export function isLoggedIn() {
  return Boolean(getToken());
}

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export async function api(path, options = {}) {
  const {
    method = 'GET',
    body = undefined,
    auth = true,
    timeoutMs = 650000,
  } = options;
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth) {
    const token = getToken();
    if (token) headers.Authorization = 'Bearer ' + token;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch('/api/v1' + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new ApiError('The request timed out. The local model may still be busy.', 0);
    }
    throw new ApiError('Cannot reach the server. Check that the app is running.', 0);
  } finally {
    clearTimeout(timer);
  }
  let payload = null;
  try {
    payload = await response.json();
  } catch {}
  if (response.status === 401 && auth) {
    clearSession();
    window.location.href = '/login?next=' + encodeURIComponent(window.location.pathname + window.location.search);
    throw new ApiError('Your session has expired. Please log in again.', 401);
  }
  if (!response.ok || (payload && payload.success === false)) {
    const message =
      payload?.error?.message || `Request failed (HTTP ${response.status})`;
    throw new ApiError(message, response.status);
  }
  return payload ? payload.data : null;
}

export async function logout() {
  try {
    if (isLoggedIn()) await api('/auth/logout', { method: 'POST', auth: true });
  } catch {}
  clearSession();
  window.location.href = '/';
}
