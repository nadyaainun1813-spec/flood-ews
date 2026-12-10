/* Akses Firebase Realtime Database & Authentication lewat REST API + streaming (Server-Sent Events). */
(function () {
  const C = window.FLOOD_CONFIG;
  const DB = C.firebase.databaseURL.replace(/\/$/, '');
  const AUTH = (C.firebase.authUrl || 'https://identitytoolkit.googleapis.com').replace(/\/$/, '');
  const TOKEN = (C.firebase.tokenUrl || 'https://securetoken.googleapis.com').replace(/\/$/, '');
  const KEY = C.firebase.apiKey;
  let session = null;
  try { session = JSON.parse(sessionStorage.getItem('fb_session') || 'null'); } catch (e) {}

  function saveSession(s) {
    session = s;
    try { s ? sessionStorage.setItem('fb_session', JSON.stringify(s)) : sessionStorage.removeItem('fb_session'); } catch (e) {}
  }

  async function signIn(email, password) {
    const r = await fetch(`${AUTH}/v1/accounts:signInWithPassword?key=${encodeURIComponent(KEY)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }) });
    const j = await r.json();
    if (!r.ok) throw new Error(({ INVALID_LOGIN_CREDENTIALS: 'Email atau password salah', INVALID_PASSWORD: 'Password salah',
      EMAIL_NOT_FOUND: 'Email tidak terdaftar', TOO_MANY_ATTEMPTS_TRY_LATER: 'Terlalu banyak percobaan, coba lagi nanti' })[j.error?.message] || j.error?.message || 'Login gagal');
    saveSession({ email: j.email, idToken: j.idToken, refreshToken: j.refreshToken, exp: Date.now() + (+j.expiresIn - 120) * 1000 });
    return session;
  }

  async function token() {
    if (!session) return null;
    if (Date.now() < session.exp) return session.idToken;
    const r = await fetch(`${TOKEN}/v1/token?key=${encodeURIComponent(KEY)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(session.refreshToken)}` });
    if (!r.ok) { saveSession(null); return null; }
    const j = await r.json();
    saveSession({ ...session, idToken: j.id_token, refreshToken: j.refresh_token, exp: Date.now() + (+j.expires_in - 120) * 1000 });
    return session.idToken;
  }

  function url(path, params = {}, tok) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) q.set(k, typeof v === 'string' && k !== 'shallow' && k !== 'limitToLast' && k !== 'limitToFirst' ? JSON.stringify(v) : v);
    if (tok) q.set('auth', tok);
    const qs = q.toString();
    return `${DB}/${path.replace(/^\//, '')}.json${qs ? '?' + qs : ''}`;
  }

  async function req(method, path, body, params) {
    const tok = method === 'GET' ? null : await token();
    if (method !== 'GET' && !tok) throw new Error('Login admin diperlukan');
    const r = await fetch(url(path, params, tok), { method, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(r.status === 401 ? 'Akses ditolak (login admin diperlukan)' : (j && j.error) || `HTTP ${r.status}`);
    return j;
  }

  /* Streaming: menjaga salinan lokal data di 'path' dan memanggil onChange(data) setiap ada perubahan. */
  function stream(path, onChange, onStatus) {
    let data = null, es = null, closed = false, retry = null;
    const setAt = (obj, parts, val) => {
      if (!parts.length) return val;
      const root = obj && typeof obj === 'object' ? { ...obj } : {};
      let cur = root;
      for (let i = 0; i < parts.length - 1; i++) {
        cur[parts[i]] = cur[parts[i]] && typeof cur[parts[i]] === 'object' ? { ...cur[parts[i]] } : {};
        cur = cur[parts[i]];
      }
      const last = parts[parts.length - 1];
      if (val === null) delete cur[last]; else cur[last] = val;
      return root;
    };
    const split = p => p.split('/').filter(Boolean);
    function open() {
      es = new EventSource(url(path));
      es.addEventListener('put', e => {
        const m = JSON.parse(e.data); data = setAt(data, split(m.path), m.data); onChange(data);
      });
      es.addEventListener('patch', e => {
        const m = JSON.parse(e.data); const base = split(m.path);
        for (const [k, v] of Object.entries(m.data || {})) data = setAt(data, [...base, ...split(k)], v);
        onChange(data);
      });
      es.onopen = () => onStatus && onStatus(true);
      es.onerror = () => { onStatus && onStatus(false); };
      es.addEventListener('cancel', () => { es.close(); if (!closed) retry = setTimeout(open, 5000); });
    }
    open();
    return { close() { closed = true; clearTimeout(retry); es && es.close(); } };
  }

  window.FB = {
    signIn, token, stream,
    signOut() { saveSession(null); },
    get user() { return session ? session.email : null; },
    get: (path, params) => req('GET', path, undefined, params),
    put: (path, body) => req('PUT', path, body),
    patch: (path, body) => req('PATCH', path, body),
    remove: path => req('DELETE', path),
  };
})();
