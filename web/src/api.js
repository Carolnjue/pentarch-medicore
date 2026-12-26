// Fetch wrapper for the MediCore local server. The session itself is an HttpOnly cookie the page cannot read;
// every request carries the selected branch, and every write carries the CSRF value from the readable mc_csrf cookie.
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
let session = store.get('mc_session'); // { user, org, branches } (older versions also kept a token here)
let branchId = store.get('mc_branch');
let onExpired = () => {};

export const getSession = () => session;
export const getBranchId = () => branchId;
// the token in a sign-in response is for older pages only; this page relies on the cookie and never stores it
export function setSession(s) { if (s) { const { token, ...rest } = s; s = rest; } session = s; store.set('mc_session', s); if (!s) setBranch(null); }
export const csrf = () => (document.cookie.match(/(?:^|; )mc_csrf=([^;]+)/) || [])[1] || '';
// headers for a raw fetch (file uploads and downloads)
export const authHeaders = (extra = {}) => ({ 'x-branch': branchId || '', 'x-csrf': csrf(), ...(session?.token ? { 'x-token': session.token } : {}), ...extra });
export function setBranch(id) { branchId = id; store.set('mc_branch', id); }
export function onSessionExpired(fn) { onExpired = fn; }

async function call(method, url, body) {
  let res;
  try {
    res = await fetch('/api' + url, {
      method,
      headers: authHeaders({ 'content-type': 'application/json' }),
      credentials: 'same-origin',
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    // the server could not be reached at all: say what to check rather than a browser error
    const online = /(pentarchcommunications\.com|pentarchsystemssolutions\.co\.ke)$/.test(location.hostname);
    throw new Error(online ? 'Cannot reach MediCore. Check this device\'s internet connection and try again.'
      : 'Cannot reach the MediCore computer. Check that it is switched on with the black MediCore window open, and that this device is on the same Wi-Fi.');
  }
  if (res.status === 502 || res.status === 503) throw new Error('MediCore is restarting. Wait a few seconds and try again.');
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session && url !== '/login') { setSession(null); onExpired(); }
  if (!res.ok) { const e = new Error(data.error || 'Something went wrong. Please try again.'); e.status = res.status; e.data = data; throw e; }
  return data;
}

export const api = {
  get: url => call('GET', url),
  post: (url, body) => call('POST', url, body || {}),
  put: (url, body) => call('PUT', url, body || {}),
  del: (url, body) => call('DELETE', url, body || {}),
};
