/* Node virtual (SIMULASI) yang meniru ESP32 DevKit V1 + HC-SR04: menghasilkan jarak (cm) dari model
   ketinggian air + noise sensor, sesekali timeout dan pantulan palsu. Data diproses dengan logika yang
   sama dengan firmware (logic.js) lalu ditulis ke Firebase dengan format yang sama. */
(function (root) {
  function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
  function gauss(rand) { let u = 0; while (!u) u = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); }

  /* Riwayat ketinggian sintetis: beberapa kejadian hujan (naik linear, tertahan, surut eksponensial). */
  function hydrograph(n, dtS, seed = 7) {
    const rand = rng(seed), U = (a, b) => a + (b - a) * rand();
    const base = 4, out = [];
    let level = base, t = 0, state = 'idle', next = U(10, 30) * 60, peak = 0, rate = 0, tau = 0, tPeak = 0, pStart = base;
    for (let i = 0; i < n; i++) {
      if (state === 'idle' && t >= next) {
        state = 'rise'; const c = rand(); rate = c < 1 / 3 ? U(0.3, 1.5) : c < 2 / 3 ? U(1.5, 5) : U(5, 10); peak = U(12, 36);
      }
      if (state === 'rise') {
        level += rate * dtS / 60;
        if (level >= peak) { level = peak; state = 'hold'; tPeak = t + U(3, 25) * 60; tau = U(6, 25) * 60; pStart = peak; }
      } else if (state === 'hold') { level = peak; if (t >= tPeak) state = 'recess'; }
      else if (state === 'recess') {
        level = base + (pStart - base) * Math.exp(-(t - tPeak) / tau);
        if (level - base < 0.3) { state = 'idle'; next = t + U(15, 50) * 60; }
      } else level = base + 0.4 * Math.sin(t / 1800);
      out.push(level); t += dtS;
    }
    return out;
  }

  /* Satu pembacaan sensor virtual. Mengembalikan jarak cm atau null (timeout). */
  function sensorReading(level, d0, rand, glitches = true, noise = 0.25) {
    const d = d0 - level + gauss(rand) * noise, r = rand();
    if (glitches && r < 0.01) return null;
    if (glitches && r < 0.017) return Math.max(3, d - (8 + 6 * rand()));
    return Math.round(d * 100) / 100;
  }

  const api = { rng, gauss, hydrograph, sensorReading };
  if (typeof module !== 'undefined') module.exports = api; else root.FloodSim = api;
})(typeof window !== 'undefined' ? window : globalThis);
