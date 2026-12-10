/* Modul AI di browser: prediksi ketinggian air 5/10/15/30 menit, prediksi risiko, ETA, evaluasi model.
   Data valid terfilter dibuat seragam pada grid 30 detik. Fitur: h, perubahan 1/2/5/10 menit, slope OLS 5 & 10 menit,
   percepatan. Target: perubahan ketinggian dH untuk tiap horizon.
   Kandidat: Persistence, Linear Trend, Linear Regression (Ridge), Random Forest.
   Evaluasi: validasi silang deret waktu 3 fold (expanding window, jeda 30 menit). MAE rata-rata terkecil dipakai. */
(function (root) {
  const GRID_S = 30, SPM = 60 / GRID_S, HORIZONS = [5, 10, 15, 30], LAGS = [1, 2, 5, 10];
  const FEATURES = ['h', ...LAGS.map(m => `d_${m}m`), 'slope_5m', 'slope_10m', 'accel'];
  const I = Object.fromEntries(FEATURES.map((f, i) => [f, i]));
  const MIN_TRAIN_ROWS = 240, MAX_GAP_STEPS = 4;
  const NAMES = { persistence: 'Persistence (baseline)', linear_trend: 'Linear Trend (OLS lokal)',
    linear_regression: 'Linear Regression (Ridge)', random_forest: 'Random Forest' };

  /* ---------------------------------------------------------------- data */
  function toGrid(pts) {                       // pts: [[t_ms, h]] urut waktu
    if (!pts.length) return { t0: null, g: [] };
    const t0 = pts[0][0], n = Math.floor((pts[pts.length - 1][0] - t0) / 1000 / GRID_S) + 1;
    const sum = new Float64Array(n), cnt = new Uint32Array(n);
    for (const [t, h] of pts) { const i = Math.floor((t - t0) / 1000 / GRID_S); sum[i] += h; cnt[i]++; }
    const g = Array.from(sum, (s, i) => cnt[i] ? s / cnt[i] : NaN);
    let prev = -1;
    for (let i = 0; i < n; i++) if (!Number.isNaN(g[i])) {
      if (prev >= 0 && i - prev > 1 && i - prev <= MAX_GAP_STEPS + 1)
        for (let k = prev + 1; k < i; k++) g[k] = g[prev] + (g[i] - g[prev]) * (k - prev) / (i - prev);
      prev = i;
    }
    return { t0, g };
  }
  const at = (g, i) => i >= 0 && i < g.length ? g[i] : NaN;
  function slope(g, i, w) {
    if (i - w + 1 < 0) return NaN;
    const c = (w - 1) / 2; let num = 0, den = 0;
    for (let k = 0; k < w; k++) { const v = g[i - w + 1 + k]; num += v * (k - c); den += (k - c) ** 2; }
    return num / den * SPM;
  }
  function featuresAt(g, i) {
    const d1 = at(g, i) - at(g, i - SPM), d1p = at(g, i - SPM) - at(g, i - 2 * SPM);
    return [g[i], ...LAGS.map(m => g[i] - at(g, i - m * SPM)), slope(g, i, 5 * SPM + 1), slope(g, i, 10 * SPM + 1), d1 - d1p];
  }
  const finite = a => a.every(Number.isFinite);
  function dataset(g) {
    const X = [], Y = [], idx = [];
    for (let i = 0; i < g.length; i++) {
      const x = featuresAt(g, i), y = HORIZONS.map(h => at(g, i + h * SPM) - g[i]);
      if (finite(x) && finite(y)) { X.push(x); Y.push(y); idx.push(i); }
    }
    return { X, Y, idx };
  }

  /* ---------------------------------------------------------------- model */
  function solve(A, b) {                       // eliminasi Gauss, A n x n
    const n = A.length, M = A.map((r, i) => [...r, ...b[i]]), m = b[0].length;
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      [M[c], M[p]] = [M[p], M[c]];
      for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k < n + m; k++) M[r][k] -= f * M[c][k]; }
    }
    return M.map((r, i) => r.slice(n).map(v => v / M[i][i]));
  }
  function fitRidge(X, Y, alpha = 1) {        // fitur distandardisasi seperti StandardScaler + Ridge
    const p = X[0].length, n = X.length;
    const mu = Array(p).fill(0), sd = Array(p).fill(0);
    X.forEach(x => x.forEach((v, j) => mu[j] += v / n));
    X.forEach(x => x.forEach((v, j) => sd[j] += (v - mu[j]) ** 2 / n));
    for (let j = 0; j < p; j++) sd[j] = Math.sqrt(sd[j]) || 1;
    const ym = HORIZONS.map((_, k) => Y.reduce((s, y) => s + y[k], 0) / n);
    const Z = X.map(x => x.map((v, j) => (v - mu[j]) / sd[j]));
    const A = Array.from({ length: p }, (_, a) => Array.from({ length: p }, (_, b) => Z.reduce((s, z) => s + z[a] * z[b], 0) + (a === b ? alpha : 0)));
    const B = Array.from({ length: p }, (_, a) => HORIZONS.map((_, k) => Z.reduce((s, z, i) => s + z[a] * (Y[i][k] - ym[k]), 0)));
    const W = solve(A, B);
    return { predict: x => HORIZONS.map((_, k) => ym[k] + x.reduce((s, v, j) => s + (v - mu[j]) / sd[j] * W[j][k], 0)) };
  }
  function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
  function fitForest(X, Y, { trees = 40, maxDepth = 10, minLeaf = 3, seed = 42 } = {}) {
    const rand = rng(seed), K = HORIZONS.length, p = X[0].length;
    const mean = ids => HORIZONS.map((_, k) => ids.reduce((s, i) => s + Y[i][k], 0) / ids.length);
    function grow(ids, depth) {
      if (depth >= maxDepth || ids.length < 2 * minLeaf) return { v: mean(ids) };
      const n = ids.length, tot = Array(K).fill(0), tot2 = Array(K).fill(0);
      ids.forEach(i => Y[i].forEach((y, k) => { tot[k] += y; tot2[k] += y * y; }));
      const parentSse = tot2.reduce((s, v, k) => s + v - tot[k] ** 2 / n, 0);
      let best = null;
      for (let f = 0; f < p; f++) {
        const sorted = [...ids].sort((a, b) => X[a][f] - X[b][f]);
        const ls = Array(K).fill(0), ls2 = Array(K).fill(0);
        for (let j = 0; j < n - 1; j++) {
          const yi = Y[sorted[j]]; for (let k = 0; k < K; k++) { ls[k] += yi[k]; ls2[k] += yi[k] * yi[k]; }
          const nl = j + 1, nr = n - nl;
          if (nl < minLeaf || nr < minLeaf || X[sorted[j]][f] === X[sorted[j + 1]][f]) continue;
          let sse = 0;
          for (let k = 0; k < K; k++) sse += ls2[k] - ls[k] ** 2 / nl + (tot2[k] - ls2[k]) - (tot[k] - ls[k]) ** 2 / nr;
          if (!best || sse < best.sse) best = { sse, f, thr: (X[sorted[j]][f] + X[sorted[j + 1]][f]) / 2 };
        }
      }
      if (!best || best.sse >= parentSse - 1e-12) return { v: mean(ids) };
      const L = ids.filter(i => X[i][best.f] <= best.thr), R = ids.filter(i => X[i][best.f] > best.thr);
      return { f: best.f, thr: best.thr, l: grow(L, depth + 1), r: grow(R, depth + 1) };
    }
    const forest = [];
    for (let t = 0; t < trees; t++) {
      const boot = Array.from({ length: X.length }, () => Math.floor(rand() * X.length));
      forest.push(grow(boot, 0));
    }
    const one = (node, x) => { while (!node.v) node = x[node.f] <= node.thr ? node.l : node.r; return node.v; };
    return { predict: x => { const s = Array(K).fill(0); forest.forEach(tr => one(tr, x).forEach((v, k) => s[k] += v / forest.length)); return s; } };
  }
  function fitModel(name, X, Y) {
    if (name === 'linear_regression') return fitRidge(X, Y);
    if (name === 'random_forest') return fitForest(X, Y);
    return null;
  }
  function predictDelta(name, model, x) {
    if (name === 'persistence') return HORIZONS.map(() => 0);
    if (name === 'linear_trend') return HORIZONS.map(h => x[I.slope_5m] * h);
    return model.predict(x);
  }

  /* ---------------------------------------------------------------- evaluasi & pelatihan */
  function evaluate(X, Y, folds = 3) {
    const n = X.length, gap = Math.max(...HORIZONS) * SPM, testLen = Math.max(30, Math.floor(n * 0.15));
    let splits = [];
    for (let k = 0; k < folds; k++) {
      const teEnd = n - (folds - 1 - k) * testLen, teStart = teEnd - testLen, trEnd = teStart - gap;
      if (trEnd >= MIN_TRAIN_ROWS) splits.push([trEnd, teStart, teEnd]);
    }
    const trainable = splits.length > 0;
    const names = trainable ? Object.keys(NAMES) : ['persistence', 'linear_trend'];
    if (!trainable) splits = [[0, 0, n]];
    const errs = Object.fromEntries(names.map(nm => [nm, []]));
    for (const [trEnd, teStart, teEnd] of splits)
      for (const nm of names) {
        const m = fitModel(nm, X.slice(0, trEnd), Y.slice(0, trEnd));
        for (let i = teStart; i < teEnd; i++) errs[nm].push(predictDelta(nm, m, X[i]).map((p, k) => p - Y[i][k]));
      }
    const metrics = {}, sd = {};
    for (const nm of names) {
      const E = errs[nm];
      metrics[nm] = {};
      HORIZONS.forEach((h, k) => {
        const col = E.map(e => e[k]);
        metrics[nm][h] = { mae: col.reduce((s, v) => s + Math.abs(v), 0) / col.length, rmse: Math.sqrt(col.reduce((s, v) => s + v * v, 0) / col.length) };
      });
      metrics[nm].mae_mean = HORIZONS.reduce((s, h) => s + metrics[nm][h].mae, 0) / HORIZONS.length;
      sd[nm] = HORIZONS.map((_, k) => { const c = E.map(e => e[k]), m = c.reduce((a, b) => a + b, 0) / c.length;
        return Math.sqrt(c.reduce((s, v) => s + (v - m) ** 2, 0) / c.length); });
    }
    return { metrics, sd, folds: trainable ? splits.length : 0, n_train: trainable ? splits[splits.length - 1][0] : 0,
             n_test: splits.reduce((s, [, a, b]) => s + b - a, 0) };
  }

  function train(pts) {
    const { g } = toGrid(pts), { X, Y } = dataset(g);
    const hours = g.length * GRID_S / 3600;
    const m = { selected: 'linear_trend', model: null, residual_sd: [0.5, 0.8, 1.1, 1.8], metrics: {},
                info: { n_rows: X.length, data_hours: hours }, trained_at: Date.now() };
    if (X.length < 40) { m.info.note = 'Data belum cukup untuk evaluasi, memakai Linear Trend.'; return m; }
    const ev = evaluate(X, Y);
    const best = Object.keys(ev.metrics).reduce((a, b) => ev.metrics[a].mae_mean <= ev.metrics[b].mae_mean ? a : b);
    const s5 = X.map(x => x[I.slope_5m]);
    Object.assign(m, { selected: best, model: fitModel(best, X, Y), residual_sd: ev.sd[best], metrics: ev.metrics });
    Object.assign(m.info, { folds: ev.folds, n_train: ev.n_train, n_test: ev.n_test, slope_range: [Math.min(...s5), Math.max(...s5)],
      note: ev.n_train ? '' : 'Linear Regression dan Random Forest ikut dibandingkan setelah data terkumpul sekitar 3,6 jam.' });
    return m;
  }

  /* ---------------------------------------------------------------- prediksi */
  function statusOf(h, c) { return h >= c.th_bahaya ? 3 : h >= c.th_siaga ? 2 : h >= c.th_waspada ? 1 : 0; }
  function chooseAndPredict(m, g, i) {
    let name = m.selected, note = '';
    const x = featuresAt(g, i);
    if (!finite(x)) return null;
    const r = m.info.slope_range, s = x[I.slope_5m];
    if ((name === 'linear_regression' || name === 'random_forest') && r && !(r[0] * 1.2 - 0.2 <= s && s <= r[1] * 1.2 + 0.2)) {
      name = 'linear_trend'; note = 'laju di luar rentang data latih';
    }
    return { name, note, delta: predictDelta(name, m.model, x) };
  }
  function forecast(m, pts, c) {               // pts: data valid terfilter ~40 menit terakhir
    if (pts.length < 3) return null;
    const [baseT, base] = pts[pts.length - 1];
    const { g } = toGrid(pts);
    let r = g.length ? chooseAndPredict(m, g, g.length - 1) : null;
    if (!r) {
      const recent = pts.filter(p => baseT - p[0] <= 300000);
      const sl = root.FloodLogic.olsSlopePerMin(recent) || 0;
      r = { name: 'linear_trend', note: 'riwayat kurang dari 10 menit', delta: HORIZONS.map(h => sl * h) };
    }
    const sd = r.name === m.selected ? m.residual_sd : HORIZONS.map(h => 0.4 + 0.08 * h);
    const hi = c.h_max_cm + 5;
    const preds = HORIZONS.map((h, j) => {
      const p = Math.min(Math.max(base + r.delta[j], 0), hi), band = 1.96 * Math.max(sd[j], 0.2);
      return { h, t: baseT + h * 60000, level: p, lower: Math.max(0, p - band), upper: Math.min(hi, p + band), status: statusOf(p, c) };
    });
    const eta = etaFromTrajectory(base, preds, c.th_bahaya);
    return { baseT, base, model: r.name, label: NAMES[r.name] + (r.note ? ` (cadangan: ${r.note})` : ''), preds,
             risk: Math.max(statusOf(base, c), ...preds.map(p => p.status)), eta: eta[0], etaMethod: eta[1] };
  }
  function etaFromTrajectory(base, preds, th) {
    if (base >= th) return [0, 'sudah_bahaya'];
    const pts = [[0, base], ...preds.map(p => [p.h, p.level])];
    for (let i = 1; i < pts.length; i++) {
      const [t0, h0] = pts[i - 1], [t1, h1] = pts[i];
      if (h0 < th && th <= h1) return [t0 + (th - h0) / (h1 - h0) * (t1 - t0), 'lintasan_prediksi'];
    }
    const [t0, h0] = pts[pts.length - 2], [t1, h1] = pts[pts.length - 1], sl = (h1 - h0) / (t1 - t0);
    if (sl > 0.05) { const eta = t1 + (th - h1) / sl; if (eta <= 180) return [eta, 'ekstrapolasi']; }
    return [null, null];
  }

  /* Aktual vs prediksi: prediksi horizon H yang dibuat H menit sebelum setiap titik dalam jendela terakhir. */
  function backtest(m, pts, H, windowMin = 60) {
    const { t0, g } = toGrid(pts), k = HORIZONS.indexOf(H), out = [];
    if (!g.length || k < 0) return { points: out, mae: null };
    const startI = Math.max(0, g.length - windowMin * SPM);
    for (let i = startI; i < g.length; i++) {
      const j = i - H * SPM; if (j < 0 || !Number.isFinite(g[i])) continue;
      const r = chooseAndPredict(m, g, j); if (!r) continue;
      out.push({ t: t0 + i * GRID_S * 1000 + GRID_S * 500, actual: g[i], pred: g[j] + r.delta[k] });
    }
    const mae = out.length ? out.reduce((s, p) => s + Math.abs(p.pred - p.actual), 0) / out.length : null;
    return { points: out, mae };
  }

  const api = { HORIZONS, NAMES, GRID_S, toGrid, train, forecast, backtest, statusOf };
  if (typeof module !== 'undefined') module.exports = api; else root.FloodAI = api;
})(typeof window !== 'undefined' ? window : globalThis);
