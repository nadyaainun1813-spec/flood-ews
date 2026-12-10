/* Logika pengolahan Flood EWS (sama persis dengan firmware ESP32 flood_logic.h).
   Dipakai oleh simulator di dashboard dan oleh pengujian.
   h = a(D0 - d) + b, validasi, moving average, laju OLS 60 s, ETA, klasifikasi + hysteresis. */
(function (root) {
  const STATUSES = ['NORMAL', 'WASPADA', 'SIAGA', 'BAHAYA'];
  const DEFAULT_CONFIG = {
    interval_s: 2, d0_cm: 45, a: 1, b: 0, blind_cm: 2.5, h_max_cm: 40,
    th_waspada: 10, th_siaga: 20, th_bahaya: 30, hysteresis_cm: 1,
    confirm_up: 2, confirm_down: 3, rate_waspada: 1, rate_siaga: 3, eta_critical_min: 5,
    filter_window: 5, rate_window_s: 60, max_rate: 40, hampel_k: 3.5, telegram_enabled: true,
  };
  const RATE_MIN_ETA = 0.05;

  const median = a => { const s = [...a].sort((x, y) => x - y), n = s.length;
    return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };

  function levelCode(h, c) {
    return h >= c.th_bahaya ? 3 : h >= c.th_siaga ? 2 : h >= c.th_waspada ? 1 : 0;
  }

  function olsSlopePerMin(pts) {            // pts: [[t_ms, h], ...]
    if (pts.length < 3) return null;
    const t0 = pts[0][0], ts = pts.map(p => (p[0] - t0) / 1000), hs = pts.map(p => p[1]);
    if (ts[ts.length - 1] - ts[0] < 10) return null;
    const tm = ts.reduce((a, b) => a + b, 0) / ts.length, hm = hs.reduce((a, b) => a + b, 0) / hs.length;
    let sxx = 0, sxy = 0;
    for (let i = 0; i < ts.length; i++) { sxx += (ts[i] - tm) ** 2; sxy += (ts[i] - tm) * (hs[i] - hm); }
    return sxx === 0 ? null : sxy / sxx * 60;
  }

  function newState(status = 0) {
    return { raw: [], dist: [], validRaw: [], filt: [], lastValid: null, streak: 0, lastT: null,
             status, pending: -1, pendingCount: 0 };
  }

  /* Proses satu pembacaan. t = waktu ms, d = jarak cm (null bila timeout). Mengubah state. */
  function step(st, c, t, d) {
    if (st.lastT !== null && t <= st.lastT) t = st.lastT + 1;
    if (d !== null && d !== undefined && !(d > 0)) d = null;
    const hr = d === null || d === undefined ? null : c.a * (c.d0_cm - d) + c.b;
    let validity = 'ok', valid = true, anomaly = null;
    if (hr === null) { valid = false; validity = 'timeout'; anomaly = 'sensor_timeout'; }
    else if (d < c.blind_cm) { valid = false; validity = 'blind_zone'; anomaly = 'blind_zone'; }
    else if (d > c.d0_cm + 5 || hr < -5 || hr > c.h_max_cm + 5) { valid = false; validity = 'out_of_range'; anomaly = 'out_of_range'; }
    else if (st.streak < 3) {
      const w = st.raw.slice(-7);
      if (w.length >= 5) {
        const med = median(w), mad = median(w.map(v => Math.abs(v - med)));
        const score = Math.abs(hr - med) / Math.max(1.4826 * mad, 0.15);
        if (score > c.hampel_k && Math.abs(hr - med) > 4) { valid = false; validity = 'spike'; anomaly = 'spike'; }
      }
      if (valid && st.lastValid) {
        const dtMin = (t - st.lastValid[0]) / 60000, jump = Math.abs(hr - st.lastValid[1]);
        if (dtMin > 0 && jump / dtMin > c.max_rate && jump > 2) { valid = false; validity = 'rate_implausible'; anomaly = 'rate_implausible'; }
      }
    }
    if (valid) {
      const rd = st.dist.slice(-40);
      if (rd.length >= 40 && Math.max(...rd) - Math.min(...rd) < 1e-6) anomaly = 'stuck_sensor';
    }
    st.streak = (validity === 'spike' || validity === 'rate_implausible') ? st.streak + 1 : 0;
    if (hr !== null && validity !== 'blind_zone' && validity !== 'out_of_range') {
      st.raw.push(hr); if (st.raw.length > 30) st.raw.shift();
      st.dist.push(d); if (st.dist.length > 60) st.dist.shift();
    }
    let h = null, rate = null, eta = null, reason = null, changed = false, base = null;
    const prev = st.status;
    if (valid) {
      st.validRaw.push(hr); if (st.validRaw.length > 30) st.validRaw.shift();
      st.lastValid = [t, hr];
      const win = st.validRaw.slice(-Math.max(1, c.filter_window));
      h = win.reduce((x, y) => x + y, 0) / win.length;
      st.filt.push([t, h]);
      while (st.filt.length && (t - st.filt[0][0]) / 1000 > c.rate_window_s) st.filt.shift();
      rate = olsSlopePerMin(st.filt);
      eta = h >= c.th_bahaya ? 0 : (rate === null || rate <= RATE_MIN_ETA) ? null : (c.th_bahaya - h) / rate;
      // klasifikasi
      const cur = st.status, up = levelCode(h, c), down = levelCode(h + c.hysteresis_cm, c);
      base = up;
      let cand, why;
      if (up > cur) { cand = up; why = 'ketinggian'; }
      else if (down < cur) { cand = down; why = 'ketinggian turun'; }
      else { cand = cur; why = 'tetap'; }
      const r = rate || 0;
      let trend = 0, tWhy = null;
      if (r >= c.rate_waspada) { trend = 1; tWhy = `laju ${r.toFixed(2)} cm/mnt`; }
      if (r >= c.rate_siaga) { trend = Math.max(1, Math.min(cand + 1, 2)); tWhy = `laju ${r.toFixed(2)} cm/mnt`; }
      if (eta !== null && eta > 0 && eta <= c.eta_critical_min && trend < 2) { trend = 2; tWhy = `ETA bahaya ${eta.toFixed(1)} mnt`; }
      if (trend > cand) { cand = trend; why = tWhy; }
      reason = why;
      if (cand === cur) { st.pending = -1; st.pendingCount = 0; }
      else {
        if (st.pending === cand) st.pendingCount += 1; else { st.pending = cand; st.pendingCount = 1; }
        const need = cand > cur ? c.confirm_up : c.confirm_down;
        if (st.pendingCount >= need) { st.status = cand; st.pending = -1; st.pendingCount = 0; changed = true; }
      }
    }
    st.lastT = t;
    return { t, d, hr, h, rate, eta, valid, validity, anomaly, status: st.status, statusName: STATUSES[st.status],
             prev, changed, reason, base, pending: st.pending, pendingCount: st.pendingCount };
  }

  const api = { STATUSES, DEFAULT_CONFIG, step, newState, levelCode, olsSlopePerMin, median };
  if (typeof module !== 'undefined') module.exports = api; else root.FloodLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
