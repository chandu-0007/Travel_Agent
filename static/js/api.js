/**
 * api.js — shared JWT session and /api/v1 helper for all WanderAI pages.
 */
(function (global) {
  'use strict';

  const ACCESS_KEY = 'wanderai_access_token';
  const REFRESH_KEY = 'wanderai_refresh_token';

  function getToken() {
    try {
      return localStorage.getItem(ACCESS_KEY) || '';
    } catch {
      return '';
    }
  }

  function setTokens(data) {
    if (!data) return;
    if (data.access_token) localStorage.setItem(ACCESS_KEY, data.access_token);
    if (data.refresh_token) localStorage.setItem(REFRESH_KEY, data.refresh_token);
  }

  function clearTokens() {
    try {
      localStorage.removeItem(ACCESS_KEY);
      localStorage.removeItem(REFRESH_KEY);
    } catch {}
  }

  function isLoggedIn() {
    return Boolean(getToken());
  }

  function loginUrl() {
    return '/login?next=' + encodeURIComponent(window.location.pathname + window.location.search);
  }

  function requireAuth() {
    if (isLoggedIn()) return true;
    window.location.href = loginUrl();
    return false;
  }

  async function request(path, options = {}) {
    const {
      method = 'GET',
      body = null,
      auth = true,
      redirectOn401 = true,
    } = options;
    const headers = { Accept: 'application/json' };
    if (body !== null && body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (auth) {
      const token = getToken();
      if (token) headers.Authorization = 'Bearer ' + token;
    }

    let res;
    try {
      res = await fetch('/api/v1' + path, {
        method,
        headers,
        body: body !== null && body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new Error('Cannot reach the server. Please check that the app is running.');
    }

    let payload = null;
    try {
      payload = await res.json();
    } catch {}

    if (res.status === 401 && auth && redirectOn401) {
      clearTokens();
      window.location.href = loginUrl();
      throw new Error('Your session has expired. Please log in again.');
    }
    if (!res.ok || (payload && payload.success === false)) {
      const message =
        payload && payload.error && payload.error.message
          ? payload.error.message
          : 'Request failed (HTTP ' + res.status + ')';
      throw new Error(message);
    }
    return payload ? payload.data : null;
  }

  const get = (path, options = {}) => request(path, { ...options, method: 'GET' });
  const post = (path, body, options = {}) =>
    request(path, { ...options, method: 'POST', body });
  const put = (path, body, options = {}) =>
    request(path, { ...options, method: 'PUT', body });
  const del = (path, options = {}) =>
    request(path, { ...options, method: 'DELETE' });

  async function logout() {
    try {
      if (isLoggedIn()) {
        await request('/auth/logout', { method: 'POST', redirectOn401: false });
      }
    } catch {}
    clearTokens();
    window.location.href = '/';
  }

  function initNav() {
    const login = document.getElementById('navLogin');
    const logoutLink = document.getElementById('navLogout');
    const logoutWrap = document.getElementById('navLogoutWrap');
    const register = document.getElementById('navRegister');
    const loggedIn = isLoggedIn();
    if (login) login.classList.toggle('d-none', loggedIn);
    if (register) register.classList.toggle('d-none', loggedIn);
    if (logoutLink) {
      if (logoutWrap) logoutWrap.classList.toggle('d-none', !loggedIn);
      logoutLink.addEventListener('click', (event) => {
        event.preventDefault();
        logout();
      });
    }
  }

  document.addEventListener('DOMContentLoaded', initNav);

  global.WanderAPI = {
    ACCESS_KEY,
    REFRESH_KEY,
    getToken,
    setTokens,
    clearTokens,
    isLoggedIn,
    requireAuth,
    loginUrl,
    request,
    get,
    post,
    put,
    del,
    logout,
  };
})(window);
