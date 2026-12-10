/* Flood EWS dashboard (versi cloud): data real-time dari Firebase Realtime Database.
   Perangkat (ESP32 atau node simulasi) menulis: devices/<id>/{latest,config,info}, readings/<id>/<t_ms>, alerts/<id>/<t_ms>. */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const L = window.FloodLogic, AI = window.FloodAI, SIM = window.FloodSim, CFG = window.FLOOD_CONFIG;
const STAT = L.STATUSES, LABEL = ['Normal', 'Waspada', 'Siaga', 'Bahaya'];
const COLORS = ['#16a34a', '#eab308', '#f97316', '#dc2626'];
const S = { devices: {}, device: null, manualPick: false, buf: [], loadedFrom: null, rangeMin: 15, recvAt: {}, lastT: {},
            alerts: [], alertKnown: null, histRows: [], histPage: 0, aiModel: null, aiFor: null, aiH: 5, seenOnline: new Set() };
const PAGE = 100;

const fmt = (v, d = 1) => (v === null || v === undefined || Number.isNaN(v)) ? '-' : Number(v).toFixed(d);
const TZ = { timeZone: 'Asia/Jakarta', hour12: false };   // seluruh waktu ditampilkan dalam WIB
const tm = ms => ms ? new Date(ms).toLocaleTimeString('en-GB', TZ) : '-';
const dt = ms => ms ? new Date(ms).toLocaleString('en-GB', TZ).replace(',', '') : '-';
const ago = ms => { if (!ms) return '-'; const s = (Date.now() - ms) / 1000;
  return s < 2 ? 'baru saja' : s < 60 ? `${Math.round(s)} detik lalu` : s < 3600 ? `${Math.round(s / 60)} menit lalu` : s < 86400 ? `${Math.round(s / 3600)} jam lalu` : `${Math.round(s / 86400)} hari lalu`; };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const num = v => (v === null || v === undefined) ? null : +v;
const ls = { get(k, d = null) { try { return localStorage.getItem(k) ?? d; } catch (e) { return d; } },
             set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} } };
const VALIDITY = { ok: 'valid', timeout: 'timeout echo', blind_zone: 'zona buta', out_of_range: 'di luar rentang', spike: 'outlier/spike', rate_implausible: 'laju tidak wajar' };
const ANOM = { sensor_timeout: 'Timeout echo', spike: 'Spike/outlier (Hampel)', rate_implausible: 'Laju tidak wajar',
  out_of_range: 'Di luar rentang', blind_zone: 'Zona buta sensor', stuck_sensor: 'Sensor macet' };

const configured = !/ISI_|NAMA-PROJECT/.test(CFG.firebase.apiKey + CFG.firebase.databaseURL);
const isSim = id => id === CFG.simDevice;
const dev = (id = S.device) => S.devices[id] || {};
const cfgOf = (id = S.device) => ({ ...L.DEFAULT_CONFIG, ...(dev(id).config || {}) });

/* Rekaman ringkas readings/<id>/<t>: {t,d,hr,h,r,e,s,v,a}. Data "latest" dipetakan ke bentuk yang sama. */
const fromLatest = x => ({ t: x.t, d: num(x.distance_cm), hr: num(x.level_raw_cm), h: num(x.level_cm), r: num(x.rate_cm_min),
  e: num(x.eta_min), s: x.status_code ?? 0, v: x.validity || 'ok', a: x.anomaly || null });
const norm = (k, x) => ({ t: +k, d: num(x.d), hr: num(x.hr), h: num(x.h), r: num(x.r), e: num(x.e), s: x.s ?? 0, v: x.v || 'ok', a: x.a || null });
const toList = obj => Object.entries(obj || {}).map(([k, x]) => norm(k, x)).sort((a, b) => a.t - b.t);

/* ---------------------------------------------------------------- tabs, tema, toast */
$$('#tabs button').forEach(b => b.onclick = () => showTab(b.dataset.tab));
$$('[data-goto]').forEach(b => b.onclick = () => showTab(b.dataset.goto));
const activeTab = () => $('.tab.active').id.slice(4);
function showTab(name) {
  $$('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tab').forEach(t => t.classList.toggle('active', t.id === 'tab-' + name));
  if (name === 'history') loadHistory();
  if (name === 'ai') openAI();
  if (name === 'alerts') { renderAlerts(); }
  if (name === 'settings') fillSettings(true);
}
$('#themeBtn').onclick = () => {
  const dark = document.documentElement.dataset.theme !== 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : '';
  ls.set('theme', dark ? 'dark' : 'light');
  buildCharts(); renderCharts(); renderState(); if (S.aiChart) { buildAiCharts(); renderAI(); }
};
function toast(title, msg, color = '#1d6fd6') {
  const el = document.createElement('div');
  el.className = 'toast'; el.style.borderLeftColor = color;
  el.innerHTML = `<b>${esc(title)}</b><span>${esc(msg)}</span>`;
  $('#toasts').prepend(el); setTimeout(() => el.remove(), 7000);
}

/* ---------------------------------------------------------------- admin */
function renderAdmin() {
  const u = FB.user, b = $('#adminBtn');
  b.textContent = u ? 'Keluar admin' : 'Masuk admin'; b.title = u ? `Masuk sebagai ${u}` : '';
  b.classList.toggle('on', !!u);
  $('#simLock').hidden = !!u;
  $('#setLock').textContent = u ? `Masuk sebagai ${u}. Perubahan pengaturan langsung tersimpan di Firebase.`
    : 'Semua orang dapat melihat dashboard. Mengubah pengaturan hanya bisa dilakukan setelah masuk sebagai admin.';
  $$('#tab-settings form input, #tab-settings form select, #tab-settings form button, #calZero, #calRef, #refLevel, #tgEnabled').forEach(el => {
    if (!el.closest('#tgForm')) el.disabled = !u; });
  $$('#simCard button, #simCard input, #simCard select').forEach(el => el.disabled = !u);
  $('#aiBackfill').disabled = !u;
}
$('#adminBtn').onclick = () => {
  if (FB.user) { if (S.sim?.running) simStop(); FB.signOut(); renderAdmin(); toast('Keluar', 'Sesi admin diakhiri.'); return; }
  $('#loginModal').hidden = false; $('#loginForm [name=email]').focus();
};
$('#loginClose').onclick = () => $('#loginModal').hidden = true;
$('#loginForm').onsubmit = async e => {
  e.preventDefault(); const f = new FormData(e.target);
  $('#loginMsg').textContent = 'Memeriksa…';
  try { await FB.signIn(f.get('email'), f.get('password')); $('#loginModal').hidden = true; $('#loginMsg').textContent = '';
    e.target.reset(); renderAdmin(); toast('Login berhasil', `Masuk sebagai ${FB.user}.`, '#16a34a'); }
  catch (err) { $('#loginMsg').textContent = err.message; }
};
async function guard(fn) {
  if (!FB.user) { toast('Login admin diperlukan', 'Masuk sebagai admin untuk melakukan aksi ini.', '#dc2626'); return; }
  try { return await fn(); } catch (e) { toast('Gagal', e.message, '#dc2626'); }
}

/* ---------------------------------------------------------------- perangkat & stream */
function onDevices(data) {
  const prev = S.devices; S.devices = data || {};
  const now = Date.now();
  for (const [id, d] of Object.entries(S.devices)) {
    const t = d.latest?.t;
    if (t && t !== S.lastT[id]) {
      // waktu terima lokal: saat dimuat pertama kali pakai timestamp server
      S.recvAt[id] = S.lastT[id] === undefined ? (d.latest.st || t) : now;
      S.lastT[id] = t;
      if (id === S.device && S.loadedFrom !== null) {
        const r = fromLatest(d.latest);
        if (!S.buf.length || r.t > S.buf[S.buf.length - 1].t) S.buf.push(r);
      }
    }
  }
  renderDeviceList();
  if (prev[S.device]?.config !== S.devices[S.device]?.config) fillSettings(false);
  renderState();
}
function online(id) {
  const d = dev(id); if (!d.latest) return false;
  const iv = cfgOf(id).interval_s || 2;
  return Date.now() - (S.recvAt[id] || 0) < Math.max(15000, iv * 4000 + 6000);
}
function renderDeviceList() {
  const ids = [...new Set([CFG.sensorDevice, ...Object.keys(S.devices).filter(i => !isSim(i)), CFG.simDevice])];
  const sel = $('#deviceSelect');
  const html = ids.map(id => `<option value="${esc(id)}">${isSim(id) ? '[SIMULASI]' : '[SENSOR]'} ${esc(id)}${online(id) ? '' : ' (offline)'}</option>`).join('');
  if (sel.dataset.html !== html) { sel.innerHTML = html; sel.dataset.html = html; }
  const realOn = ids.find(id => !isSim(id) && online(id));
  if (!S.device) {
    selectDevice(realOn || (online(CFG.simDevice) ? CFG.simDevice : CFG.sensorDevice));
  } else if (realOn && !S.manualPick && realOn !== S.device && !S.seenOnline.has(realOn)) {
    toast('Sensor ESP32 terdeteksi', `Dashboard beralih ke ${realOn} (data sensor sungguhan).`, '#16a34a');
    selectDevice(realOn);
  }
  ids.filter(online).forEach(id => S.seenOnline.add(id));
  sel.value = S.device;
}
$('#deviceSelect').onchange = e => { S.manualPick = true; selectDevice(e.target.value); };
async function selectDevice(id) {
  S.device = id; S.buf = []; S.loadedFrom = null; S.aiModel = null; S.histRows = []; S.alertKnown = null; S.alerts = [];
  $('#deviceSelect').value = id;
  renderState(); fillSettings(true); renderAlerts();
  await ensureLoaded(Date.now() - Math.max(S.rangeMin, 40) * 60000);
  renderCharts(); pollAlerts();
  if (activeTab() === 'ai') openAI();
  if (activeTab() === 'history') loadHistory();
}
/* Muat riwayat dari Firebase sampai waktu 'from' (memperluas buffer ke belakang). */
async function ensureLoaded(from) {
  const id = S.device;
  if (S.loadedFrom !== null && S.loadedFrom <= from) return;
  const end = S.loadedFrom === null ? undefined : String(S.loadedFrom - 1);
  const data = await FB.get(`readings/${id}`, { orderBy: '$key', startAt: String(Math.floor(from)), endAt: end }).catch(() => null);
  if (id !== S.device) return;
  const older = toList(data);
  if (S.loadedFrom === null) {
    S.buf = older;
    const l = dev(id).latest; if (l && (!S.buf.length || l.t > S.buf[S.buf.length - 1].t)) S.buf.push(fromLatest(l));
  } else S.buf = [...older, ...S.buf];
  S.loadedFrom = from;
}

/* ---------------------------------------------------------------- status & KPI */
function renderState() {
  const id = S.device; if (!id) return;
  const d = dev(id), c = cfgOf(id), x = d.latest, on = online(id);
  const lastValid = [...S.buf].reverse().find(r => r.h !== null) || (x && x.level_cm != null ? fromLatest(x) : null);
  const banner = $('#sourceBanner');
  if (!configured) {
    banner.className = 'banner warn';
    banner.innerHTML = 'Firebase belum dikonfigurasi. Isi <code>apiKey</code> dan <code>databaseURL</code> di <code>js/config.js</code>.';
  } else if (isSim(id)) {
    banner.className = 'banner sim';
    banner.innerHTML = 'MODE SIMULASI: data dihasilkan node virtual di browser admin, BUKAN pembacaan sensor HC-SR04 fisik.' +
      (on ? '' : ' Node simulasi sedang tidak berjalan; admin dapat menyalakannya lewat panel Kontrol simulasi.');
  } else {
    banner.className = on ? 'banner real' : 'banner warn';
    banner.textContent = on ? `Sumber data: sensor fisik HC-SR04 via ESP32 DevKit V1 (${id})${x?.ip ? ' · IP lokal ' + x.ip : ''} · Firebase Realtime Database`
      : x ? `Sensor ${id} OFFLINE: data terakhir ${ago(S.recvAt[id])}. Periksa daya, Wi-Fi, dan Serial Monitor ESP32.`
          : `Belum ada data dari ESP32 ${id}. Nyalakan ESP32 dengan firmware yang sudah diisi kredensial Firebase.`;
  }
  const st = x?.status_code ?? 0, color = COLORS[st];
  $('#kLevel').textContent = fmt(lastValid?.h);
  $('#kLevelSub').textContent = lastValid ? `mentah ${fmt(lastValid.hr)} cm · jarak ${fmt(lastValid.d)} cm` : 'belum ada data';
  const rate = lastValid?.r;
  $('#kRate').textContent = rate == null ? '-' : (rate > 0 ? '+' : '') + fmt(rate, 2);
  $('#kRateSub').textContent = rate == null ? 'butuh ≥3 data dalam 60 detik' : (rate > 0.05 ? 'air naik' : rate < -0.05 ? 'air turun' : 'stabil') + ' · regresi 60 detik';
  $('#kStatus').textContent = x ? LABEL[st] : '-';
  $('#kStatus').style.color = color;
  $('#statusCard').style.borderLeftColor = color;
  $('#statusCard').style.background = x ? `linear-gradient(90deg, ${color}1f, transparent 70%)` : '';
  const pi = x?.pending ? STAT.indexOf(x.pending) : -1;
  const pend = pi >= 0 ? ` · menuju ${LABEL[pi]} (${x.pending_count}/${pi > st ? c.confirm_up : c.confirm_down})` : '';
  const rs = x?.reason;
  $('#kStatusSub').textContent = x ? ((rs && !['tetap', 'ketinggian turun'].includes(rs) ? `pemicu: ${rs}` : 'berdasarkan ketinggian') + pend) : 'belum ada data';
  const eta = lastValid?.e;
  $('#kEta').textContent = !lastValid ? '-' : eta == null ? 'Tidak naik' : eta === 0 ? 'Tercapai' : `${fmt(eta, 1)} mnt`;
  $('#kEta').style.color = eta != null && eta <= c.eta_critical_min ? COLORS[3] : '';
  $('#kEtaSub').textContent = `ambang Bahaya ${fmt(c.th_bahaya)} cm`;
  $('#kConn').innerHTML = on ? '<span style="color:#16a34a">● Online</span>' : '<span style="color:#dc2626">● Offline</span>';
  $('#kConnSub').textContent = x ? `sensor: ${x.valid ? 'normal' : VALIDITY[x.validity] || x.validity}${x.rssi != null ? ' · RSSI ' + x.rssi + ' dBm' : ''}` : '-';
  $('#kUpdated').textContent = tm(x?.t);
  $('#kUpdatedSub').textContent = x ? `${ago(x.t)} · interval ${fmt(c.interval_s, 1)} s` : 'belum ada data';
  drawTank(lastValid, c, x ? st : null);
  $('#calcBox').innerHTML = lastValid ? `Konversi: h = a·(D0 - d) + b = ${fmt(c.a, 3)}·(${fmt(c.d0_cm, 2)} - ${fmt(lastValid.d, 2)}) + ${fmt(c.b, 2)} = <b>${fmt(lastValid.hr, 2)} cm</b><br>Moving average ${c.filter_window} sampel → <b>${fmt(lastValid.h, 2)} cm</b>` +
    (x && !x.valid ? `<br><span style="color:#dc2626">Data terakhir ditolak: ${esc(VALIDITY[x.validity] || x.validity)}</span>` : '') : 'Menunggu data…';
  $('#simCard').hidden = !isSim(id);
  if (isSim(id)) renderSim();
  const unread = unreadCount(); $('#alertCount').hidden = !unread; $('#alertCount').textContent = unread;
  if (activeTab() === 'settings') renderDevInfo();
}
setInterval(() => { renderDeviceList(); renderState(); }, 1000);

/* ---------------------------------------------------------------- tangki */
function drawTank(lv, c, st) {
  const H = c.h_max_cm, x0 = 56, y0 = 40, w = 120, h = 230;
  const yOf = v => y0 + h - Math.max(0, Math.min(v, H)) / H * h;
  const level = lv?.h ?? 0, color = st === null ? cssVar('--muted') : COLORS[st];
  const th = [['Waspada', c.th_waspada, COLORS[1]], ['Siaga', c.th_siaga, COLORS[2]], ['Bahaya', c.th_bahaya, COLORS[3]]];
  const ink = cssVar('--text'), muted = cssVar('--muted'), border = cssVar('--border'), wy = yOf(level);
  $('#tank').innerHTML = `
    <defs><linearGradient id="wg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8ecae6"/><stop offset="1" stop-color="#1d6fd6"/></linearGradient></defs>
    <rect x="${x0 + 35}" y="6" width="50" height="18" rx="4" fill="#0b2545"/><circle cx="${x0 + 50}" cy="15" r="6" fill="#8ecae6"/><circle cx="${x0 + 70}" cy="15" r="6" fill="#8ecae6"/>
    <text x="${x0 + 92}" y="19" font-size="10" fill="${muted}">HC-SR04</text>
    <line x1="${x0 + 60}" y1="26" x2="${x0 + 60}" y2="${wy - 2}" stroke="${muted}" stroke-dasharray="3 3"/>
    <text x="${x0 + 64}" y="${(26 + wy) / 2}" font-size="10" fill="${muted}">d = ${fmt(lv?.d)} cm</text>
    <rect x="${x0}" y="${wy}" width="${w}" height="${y0 + h - wy}" fill="url(#wg)" opacity=".85" style="transition:all .6s"/>
    <path d="M${x0} ${wy} q15 -4 30 0 t30 0 t30 0 t30 0" fill="none" stroke="#fff" stroke-opacity=".7"/>
    <rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="none" stroke="${ink}" stroke-width="2" rx="3"/>
    ${th.map(([n, v, col]) => `<line x1="${x0 - 8}" x2="${x0 + w + 8}" y1="${yOf(v)}" y2="${yOf(v)}" stroke="${col}" stroke-width="2" stroke-dasharray="6 4"/>
      <text x="${x0 + w + 12}" y="${yOf(v) + 4}" font-size="10.5" fill="${col}" font-weight="600">${n} ${fmt(v, 0)}</text>`).join('')}
    ${[0, 10, 20, 30, 40].filter(v => v <= H).map(v => `<text x="${x0 - 12}" y="${yOf(v) + 4}" font-size="10" text-anchor="end" fill="${muted}">${v}</text>`).join('')}
    <text x="${x0 + w / 2}" y="${Math.min(wy + 22, y0 + h - 8)}" font-size="17" font-weight="700" text-anchor="middle" fill="#fff">${fmt(lv ? level : null)} cm</text>
    <text x="${x0 + w / 2}" y="${y0 + h + 22}" font-size="12" font-weight="600" text-anchor="middle" fill="${color}">${st === null ? '-' : LABEL[st]}</text>
    <line x1="${x0}" x2="${x0 + w}" y1="${y0 + h}" y2="${y0 + h}" stroke="${border}"/>`;
}

/* ---------------------------------------------------------------- grafik */
const xScale = () => ({ type: 'linear', grid: { color: cssVar('--border') }, ticks: { maxTicksLimit: 7, callback: v => tm(v) } });
const tooltip = { mode: 'index', intersect: false, callbacks: { title: it => it.length ? tm(it[0].parsed.x) : '' } };
function buildCharts() {
  S.levelChart?.destroy(); S.rateChart?.destroy();
  Chart.defaults.font.family = 'Poppins, system-ui, sans-serif';
  Chart.defaults.color = cssVar('--muted');
  const grid = cssVar('--border');
  S.levelChart = new Chart($('#levelChart'), { type: 'line', data: { datasets: [
    { label: 'Ketinggian terfilter (cm)', data: [], borderColor: '#1d6fd6', backgroundColor: 'rgba(29,111,214,.12)', fill: 'start', borderWidth: 2.2, pointRadius: 0, tension: .25 },
    { label: 'Pembacaan mentah (cm)', data: [], borderColor: 'transparent', backgroundColor: '#8ecae6', pointRadius: 2, showLine: false },
    { label: 'Ditolak / anomali', data: [], borderColor: 'transparent', backgroundColor: '#dc2626', pointRadius: 4, pointStyle: 'crossRot', pointBorderColor: '#dc2626', pointBorderWidth: 2, showLine: false },
    { label: 'Waspada', data: [], borderColor: COLORS[1], borderDash: [6, 4], borderWidth: 1.5, pointRadius: 0 },
    { label: 'Siaga', data: [], borderColor: COLORS[2], borderDash: [6, 4], borderWidth: 1.5, pointRadius: 0 },
    { label: 'Bahaya', data: [], borderColor: COLORS[3], borderDash: [6, 4], borderWidth: 1.5, pointRadius: 0 },
  ] }, options: { animation: false, maintainAspectRatio: false, parsing: false, interaction: { mode: 'nearest', intersect: false },
    scales: { x: xScale(), y: { min: 0, grid: { color: grid }, title: { display: true, text: 'cm' } } },
    plugins: { legend: { labels: { boxWidth: 12, usePointStyle: true } }, tooltip } } });
  S.rateChart = new Chart($('#rateChart'), { type: 'line', data: { datasets: [{ label: 'Laju (cm/menit)', data: [], borderColor: '#0b2545', borderWidth: 1.8, pointRadius: 0, tension: .2,
    segment: { borderColor: c => c.p1.parsed.y > 0.05 ? '#f97316' : c.p1.parsed.y < -0.05 ? '#1d6fd6' : '#64748b' } }] },
    options: { animation: false, maintainAspectRatio: false, parsing: false, scales: { x: xScale(), y: { grid: { color: grid } } }, plugins: { legend: { display: false }, tooltip } } });
}
const thin = (arr, max = 1500) => { if (arr.length <= max) return arr; const k = Math.ceil(arr.length / max); return arr.filter((_, i) => i % k === 0 || i === arr.length - 1); };
function renderCharts() {
  if (!S.levelChart) return;
  const lo = Date.now() - S.rangeMin * 60000, items = S.buf.filter(r => r.t >= lo), c = cfgOf();
  const ds = S.levelChart.data.datasets;
  ds[0].data = thin(items.filter(r => r.h !== null).map(r => ({ x: r.t, y: r.h })));
  ds[1].data = thin(items.filter(r => r.v === 'ok' && r.hr !== null).map(r => ({ x: r.t, y: r.hr })));
  ds[2].data = items.filter(r => r.v !== 'ok' && r.hr !== null && r.hr > -5 && r.hr < c.h_max_cm + 20).map(r => ({ x: r.t, y: r.hr }));
  const x0 = items.length ? items[0].t : lo, x1 = items.length ? items[items.length - 1].t : Date.now();
  [c.th_waspada, c.th_siaga, c.th_bahaya].forEach((v, i) => ds[3 + i].data = [{ x: x0, y: v }, { x: x1, y: v }]);
  S.levelChart.options.scales.y.max = Math.ceil(Math.max(c.th_bahaya + 5, ...ds[0].data.map(p => p.y + 2)) / 5) * 5;
  [S.levelChart, S.rateChart].forEach(ch => { ch.options.scales.x.min = items.length ? undefined : lo; ch.options.scales.x.max = items.length ? undefined : Date.now(); });
  S.levelChart.update('none');
  S.rateChart.data.datasets[0].data = thin(items.filter(r => r.r !== null).map(r => ({ x: r.t, y: r.r })));
  S.rateChart.update('none');
}
setInterval(() => { if (activeTab() === 'monitor') renderCharts(); }, 2000);
$$('#rangeSeg button').forEach(b => b.onclick = async () => {
  $$('#rangeSeg button').forEach(x => x.classList.toggle('active', x === b));
  S.rangeMin = +b.dataset.min; await ensureLoaded(Date.now() - S.rangeMin * 60000); renderCharts();
});

/* ---------------------------------------------------------------- peringatan */
async function pollAlerts() {
  const id = S.device; if (!id || !configured) return;
  const data = await FB.get(`alerts/${id}`, { orderBy: '$key', limitToLast: 200 }).catch(() => null);
  if (id !== S.device) return;
  const list = Object.entries(data || {}).map(([k, a]) => ({ key: +k, ...a })).sort((a, b) => b.key - a.key);
  const newest = list[0]?.key || 0;
  if (S.alertKnown !== null) list.filter(a => a.key > S.alertKnown).reverse().forEach(a => {
    toast(alertTitle(a) + (isSim(id) ? ' (simulasi)' : ''), alertMsg(a), COLORS[STAT.indexOf(a.status)]);
    beep(STAT.indexOf(a.status)); browserNotify(a);
  });
  S.alertKnown = Math.max(S.alertKnown || 0, newest);
  S.alerts = list; renderAlerts(); renderState();
}
setInterval(pollAlerts, 4000);
const alertTitle = a => `Status ${STAT.indexOf(a.status) > STAT.indexOf(a.prev) ? 'naik' : 'turun'}: ${LABEL[STAT.indexOf(a.prev)] || '-'} → ${LABEL[STAT.indexOf(a.status)] || a.status}`;
const alertMsg = a => `Ketinggian ${fmt(a.level)} cm${a.rate != null ? `, laju ${a.rate > 0 ? '+' : ''}${fmt(a.rate, 2)} cm/menit` : ''}${a.eta != null ? (a.eta === 0 ? ', sudah mencapai Bahaya' : `, estimasi Bahaya ${fmt(a.eta, 1)} menit`) : ''}. Pemicu: ${a.reason || '-'}.`;
const readKey = () => +ls.get('alertRead:' + S.device, '0');
const unreadCount = () => S.alerts.filter(a => a.key > readKey()).length;
function alertItem(a, compact) {
  const tg = { ok: '<span class="tag ok">Telegram terkirim</span>', gagal: '<span class="tag bad">Telegram gagal</span>',
    off: '<span class="tag">Telegram nonaktif</span>', terkirim: '<span class="tag ok">Telegram dikirim</span>' }[a.telegram] || '';
  return `<li class="${a.key > readKey() ? 'unread' : ''}"><span class="bar" style="background:${COLORS[STAT.indexOf(a.status)] || '#64748b'}"></span><div>
    <div class="t">${esc(alertTitle(a))}${a.source === 'simulasi' ? ' <span class="tag sim">SIMULASI</span>' : ''}</div>
    ${compact ? '' : `<div class="m">${esc(alertMsg(a))}</div>`}
    <div class="meta">${esc(dt(a.key))} WIB · ${esc(S.device)}${a.level != null ? ` · ${fmt(a.level)} cm` : ''} ${compact ? '' : tg}</div></div></li>`;
}
function renderAlerts() {
  const none = '<li class="muted">Belum ada peringatan.</li>';
  $('#alertList').innerHTML = S.alerts.length ? S.alerts.map(a => alertItem(a, false)).join('') : none;
  $('#recentAlerts').innerHTML = S.alerts.length ? S.alerts.slice(0, 5).map(a => alertItem(a, true)).join('') : none;
}
$('#ackBtn').onclick = () => { ls.set('alertRead:' + S.device, String(S.alerts[0]?.key || 0)); renderAlerts(); renderState(); };
let audioCtx;
function beep(rank) {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    for (let i = 0; i < Math.max(1, rank); i++) {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = 660 + rank * 140; o.connect(g); g.connect(audioCtx.destination);
      const t = audioCtx.currentTime + i * 0.22;
      g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.18); o.start(t); o.stop(t + 0.2);
    }
  } catch (e) {}
}
function browserNotify(a) {
  try { if ('Notification' in window && Notification.permission === 'granted') new Notification('Flood EWS: ' + alertTitle(a), { body: alertMsg(a) }); } catch (e) {}
}
$('#notifPermBtn').onclick = async () => {
  if (!('Notification' in window)) return toast('Tidak didukung', 'Browser tidak mendukung notifikasi.');
  const p = await Notification.requestPermission(); toast('Notifikasi browser', p === 'granted' ? 'Aktif.' : 'Izin ditolak.');
};

/* ---------------------------------------------------------------- riwayat */
const toWibInput = ms => new Date(ms + 7 * 3600000).toISOString().slice(0, 19);
const fromWibInput = v => Date.parse(v.length === 16 ? v + ':00+07:00' : v + '+07:00');
async function loadHistory() {
  if (!S.device) return;
  const f = new FormData($('#histForm'));
  if (!f.get('start')) { $('#histForm [name=start]').value = toWibInput(Date.now() - 3600000); }
  const start = fromWibInput($('#histForm [name=start]').value), endV = $('#histForm [name=end]').value, end = endV ? fromWibInput(endV) : Date.now() + 60000;
  $('#histTotal').textContent = 'Memuat…';
  const data = await FB.get(`readings/${S.device}`, { orderBy: '$key', startAt: String(start), endAt: String(end), limitToLast: 5000 }).catch(e => { toast('Gagal memuat', e.message, '#dc2626'); return null; });
  const st = f.get('status');
  S.histRows = toList(data).filter(r => !st || STAT[r.s] === st).reverse();
  S.histPage = 0; renderHistory();
}
function renderHistory() {
  const rows = S.histRows, src = isSim(S.device) ? '<span class="tag sim">simulasi</span>' : '<span class="tag">sensor</span>';
  $('#histTotal').textContent = `${rows.length} baris${rows.length >= 5000 ? ' (maksimum 5000, persempit rentang waktu)' : ''}`;
  $('#histBody').innerHTML = rows.slice(S.histPage * PAGE, (S.histPage + 1) * PAGE).map(r => `<tr>
    <td>${esc(dt(r.t))}</td><td>${src}</td><td>${fmt(r.d, 2)}</td><td>${fmt(r.hr, 2)}</td><td>${fmt(r.h, 2)}</td>
    <td>${r.r == null ? '-' : (r.r > 0 ? '+' : '') + fmt(r.r, 2)}</td>
    <td><span class="badge ${STAT[r.s]}" style="background:${COLORS[r.s]}">${LABEL[r.s]}</span></td>
    <td>${r.v === 'ok' ? 'valid' : `<span style="color:#dc2626">${esc(VALIDITY[r.v] || r.v)}</span>`}</td></tr>`).join('') ||
    '<tr><td colspan="8" class="muted">Tidak ada data.</td></tr>';
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  $('#pageInfo').textContent = `Halaman ${S.histPage + 1} / ${pages}`;
  $('#prevPage').disabled = S.histPage === 0; $('#nextPage').disabled = S.histPage + 1 >= pages;
}
$('#histForm').onsubmit = e => { e.preventDefault(); loadHistory(); };
$('#histReset').onclick = () => { $('#histForm').reset(); loadHistory(); };
$('#prevPage').onclick = () => { S.histPage = Math.max(0, S.histPage - 1); renderHistory(); };
$('#nextPage').onclick = () => { S.histPage++; renderHistory(); };
$('#csvBtn').onclick = () => {
  const head = 'waktu_wib,device_id,sumber,jarak_cm,tinggi_mentah_cm,tinggi_terfilter_cm,laju_cm_menit,eta_bahaya_menit,status,validitas,anomali';
  const lines = [...S.histRows].reverse().map(r => [dt(r.t), S.device, isSim(S.device) ? 'simulasi' : 'sensor', r.d, r.hr, r.h, r.r, r.e, STAT[r.s], r.v, r.a || '']
    .map(v => v == null ? '' : v).join(','));
  const blob = new Blob([head + '\n' + lines.join('\n')], { type: 'text/csv' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = `riwayat_${S.device}_${new Date().toISOString().slice(0, 10)}.csv`; a.click(); URL.revokeObjectURL(a.href);
};

/* ---------------------------------------------------------------- pengaturan */
function renderDevInfo() {
  const d = dev(), x = d.latest, c = cfgOf();
  const rows = [['ID', S.device], ['Jenis', isSim(S.device) ? 'Node virtual (SIMULASI)' : (d.info?.hw || 'ESP32 DevKit V1 + HC-SR04')],
    ['Koneksi', online(S.device) ? 'Online' : 'Offline'], ['Status sensor', x ? (x.valid ? 'normal' : VALIDITY[x.validity] || x.validity) : '-'],
    ['Terakhir terlihat', x ? dt(x.st || x.t) : '-'], ['Firmware', x?.fw || d.info?.fw || '-'], ['Alamat IP lokal', x?.ip || '-'],
    ['RSSI Wi-Fi', x?.rssi != null ? x.rssi + ' dBm' : '-'], ['Interval kirim', c.interval_s + ' detik'], ['Penyimpanan', 'Firebase Realtime Database']];
  $('#devInfo').innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
}
function fillSettings(force) {
  const c = cfgOf();
  for (const form of [$('#thForm'), $('#calForm')])
    $$('input', form).forEach(el => { if (el.name in c && (force || document.activeElement !== el)) el.value = c[el.name]; });
  $('#tgEnabled').checked = c.telegram_enabled !== false;
  const tok = ls.get('tg_token'), chat = ls.get('tg_chat');
  $('#tgForm [name=chat]').value = chat || '';
  $('#tgForm [name=token]').placeholder = tok ? `tersimpan (${tok.slice(0, 6)}…) isi untuk mengganti` : '123456:ABC...';
  const ready = isSim(S.device) ? !!(tok && chat) : true;
  $('#tgState').textContent = c.telegram_enabled === false ? 'nonaktif' : ready ? 'aktif' : 'token belum diisi';
  $('#tgState').className = 'tag ' + (c.telegram_enabled !== false && ready ? 'ok' : 'bad');
  renderDevInfo(); renderAdmin();
}
async function saveConfig(patch) {
  await guard(async () => {
    const clean = {};
    for (const [k, v] of Object.entries(patch)) clean[k] = typeof v === 'boolean' ? v : +v;
    if (Object.values(clean).some(v => typeof v === 'number' && !Number.isFinite(v))) throw new Error('Isian harus berupa angka.');
    if (!(clean.th_waspada < clean.th_siaga && clean.th_siaga < clean.th_bahaya) && 'th_waspada' in clean) throw new Error('Threshold harus Waspada < Siaga < Bahaya.');
    await FB.patch(`devices/${S.device}/config`, { ...cfgOf(), ...clean });
    toast('Tersimpan', isSim(S.device) ? 'Pengaturan diperbarui.' : 'Pengaturan disimpan; ESP32 menerapkannya paling lambat 30 detik.');
  });
}
const formObj = form => Object.fromEntries($$('input', form).filter(el => el.name).map(el => [el.name, el.value]));
$('#thForm').onsubmit = e => { e.preventDefault(); saveConfig(formObj(e.target)); };
$('#calForm').onsubmit = e => { e.preventDefault(); saveConfig(formObj(e.target)); };
$('#tgEnabled').onchange = e => saveConfig({ telegram_enabled: e.target.checked });
const recentDist = () => S.buf.slice(-20).filter(r => r.d !== null && r.v === 'ok').map(r => r.d);
$('#calZero').onclick = () => {
  const ds = recentDist(); if (ds.length < 5) return toast('Data kurang', 'Butuh minimal 5 jarak valid terbaru.', '#dc2626');
  const d0 = Math.round(L.median(ds) * 100) / 100;
  saveConfig({ d0_cm: d0, b: 0 }).then(() => $('#calMsg').textContent = `D0 = ${d0} cm (median ${ds.length} jarak terakhir).`);
};
$('#calRef').onclick = () => {
  const v = parseFloat($('#refLevel').value); if (Number.isNaN(v)) return toast('Isi tinggi referensi', 'Masukkan ketinggian hasil ukur penggaris.', '#dc2626');
  const ds = recentDist(); if (ds.length < 5) return toast('Data kurang', 'Butuh minimal 5 jarak valid terbaru.', '#dc2626');
  const c = cfgOf(), md = L.median(ds), d0 = Math.round((md + (v - c.b) / c.a) * 100) / 100;
  saveConfig({ d0_cm: d0 }).then(() => $('#calMsg').textContent = `D0 = ${d0} cm (median jarak ${fmt(md, 2)} cm).`);
};
$('#tgForm').onsubmit = e => {
  e.preventDefault(); const f = new FormData(e.target);
  if (f.get('token')) ls.set('tg_token', f.get('token').trim());
  ls.set('tg_chat', String(f.get('chat') || '').trim());
  $('#tgForm [name=token]').value = ''; fillSettings(true); toast('Tersimpan', 'Token Telegram disimpan di browser ini.');
};
async function sendTelegram(text) {
  const tok = ls.get('tg_token'), chat = ls.get('tg_chat');
  if (!tok || !chat) return 'off';
  const body = new URLSearchParams({ chat_id: chat, text, parse_mode: 'HTML' });
  try { const r = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', body }); return r.ok ? 'ok' : 'gagal'; }
  catch (e) { try { await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', body, mode: 'no-cors' }); return 'terkirim'; } catch (e2) { return 'gagal'; } }
}
$('#tgTest').onclick = async () => {
  $('#tgMsg').textContent = 'Mengirim…';
  const r = await sendTelegram('✅ <b>Flood EWS</b>: pesan tes dari dashboard berhasil diterima.');
  $('#tgMsg').textContent = { ok: 'Pesan tes terkirim ke Telegram.', terkirim: 'Permintaan terkirim; periksa chat Telegram.', off: 'Isi token dan chat ID lalu simpan terlebih dahulu.', gagal: 'Gagal mengirim. Periksa token dan chat ID.' }[r];
};

/* ---------------------------------------------------------------- simulasi (berjalan di browser admin) */
S.sim = { running: false, level: 5, target: 5, speed: 6, glitches: true, st: null, timer: null, rand: SIM.rng(Date.now() % 100000), busy: false };
function renderSim() {
  const sm = S.sim, c = cfgOf(CFG.simDevice), btn = $('#simToggle');
  btn.textContent = sm.running ? '■ Hentikan simulasi' : '▶ Mulai simulasi';
  btn.classList.toggle('stop', sm.running);
  $('#simInfo').textContent = sm.running ? `air sebenarnya ${fmt(sm.level)} cm → target ${fmt(sm.target)} cm` :
    online(CFG.simDevice) ? 'simulasi sedang dijalankan admin lain' : 'node virtual berhenti';
  const rng = $('#targetRange'); rng.max = c.h_max_cm;
  if (document.activeElement !== rng) rng.value = sm.target;
  $('#targetVal').textContent = fmt(sm.target);
  const sel = $('#speedSel');
  if (document.activeElement !== sel) {
    if (![...sel.options].some(o => +o.value === sm.speed)) sel.add(new Option(`${sm.speed} cm/menit (skenario)`, sm.speed));
    sel.value = sm.speed;
  }
  $('#glitchChk').checked = sm.glitches;
}
function recordBody(id, r, extra) {
  const c = cfgOf(id), key = String(r.t);
  const latest = { t: r.t, st: { '.sv': 'timestamp' }, distance_cm: r.d, level_raw_cm: r.hr, level_cm: r.h, rate_cm_min: r.rate, eta_min: r.eta,
    status: r.statusName, status_code: r.status, reason: r.valid ? r.reason : null, valid: r.valid, validity: r.validity, anomaly: r.anomaly,
    pending: r.pending >= 0 ? STAT[r.pending] : null, pending_count: r.pendingCount, valid_pings: r.d === null ? 0 : 7, rssi: extra.rssi,
    fw: 'virtual-node-1.0', ip: null, source: 'simulasi', interval_s: c.interval_s };
  const rec = { t: r.t, d: r.d, hr: r.hr, h: r.h, r: r.rate, e: r.eta, s: r.status, v: r.validity, a: r.anomaly, rs: extra.rssi };
  const round = o => { for (const k in o) if (typeof o[k] === 'number') o[k] = Math.round(o[k] * 1000) / 1000; return o; };
  const out = { [`readings/${id}/${key}`]: round(rec) };
  if (extra.latest !== false) out[`devices/${id}/latest`] = round(latest);
  if (r.changed) out[`alerts/${id}/${key}`] = round({ t: r.t, kind: 'status_change', status: r.statusName, prev: STAT[r.prev], level: r.h, rate: r.rate,
    eta: r.eta, reason: r.reason, source: 'simulasi', telegram: extra.telegram || 'off' });
  return out;
}
function telegramText(r) {
  const icon = ['🟢', '🟡', '🟠', '🔴'][r.status];
  return `${icon} <b>[SIMULASI] Status ${r.status > r.prev ? 'naik' : 'turun'} menjadi ${LABEL[r.status]}</b>\nPerangkat: ${CFG.simDevice}\nWaktu: ${dt(r.t)} WIB\n` +
    `Ketinggian air: <b>${fmt(r.h)} cm</b>\n${r.rate != null ? `Laju: ${r.rate > 0 ? '+' : ''}${fmt(r.rate, 2)} cm/menit\n` : ''}` +
    `${r.eta != null ? (r.eta === 0 ? 'Estimasi ke Bahaya: sudah tercapai\n' : `Estimasi ke Bahaya: ${fmt(r.eta, 1)} menit\n`) : ''}Pemicu: ${r.reason}`;
}
async function ensureSimDevice() {
  const id = CFG.simDevice;
  if (!dev(id).config) await FB.put(`devices/${id}/config`, { ...L.DEFAULT_CONFIG });
  await FB.patch(`devices/${id}/info`, { name: 'Node virtual', source: 'simulasi', hw: 'Node virtual (SIMULASI)', fw: 'virtual-node-1.0' });
}
async function simStart() {
  const sm = S.sim; if (sm.running) return;
  await ensureSimDevice();
  const x = dev(CFG.simDevice).latest;
  sm.st = L.newState(x?.status_code ?? 0);
  if (x?.level_cm != null && !sm.started) { sm.level = sm.target = Math.max(0, x.level_cm); }
  sm.started = true; sm.running = true; sm.last = Date.now();
  const tick = async () => {
    if (!sm.running) return;
    const c = cfgOf(CFG.simDevice), now = Date.now(), dtS = (now - sm.last) / 1000; sm.last = now;
    const stepCm = sm.speed * dtS / 60;
    sm.level = Math.abs(sm.target - sm.level) <= stepCm ? sm.target : sm.level + (sm.target > sm.level ? stepCm : -stepCm);
    const d = SIM.sensorReading(sm.level, c.d0_cm, sm.rand, sm.glitches);
    const r = L.step(sm.st, c, now, d);
    const tg = r.changed && c.telegram_enabled !== false ? await sendTelegram(telegramText(r)) : 'off';
    try { await FB.patch('', recordBody(CFG.simDevice, r, { rssi: Math.round(-58 + SIM.gauss(sm.rand) * 3), telegram: tg })); }
    catch (e) { if (/login/i.test(e.message)) { simStop(); toast('Simulasi berhenti', e.message, '#dc2626'); return; } }
    sm.timer = setTimeout(tick, Math.max(500, c.interval_s * 1000));
    if (isSim(S.device)) renderSim();
  };
  tick(); renderSim();
}
function simStop() { S.sim.running = false; clearTimeout(S.sim.timer); renderSim(); }
const setTarget = (v, speed) => { const c = cfgOf(CFG.simDevice); S.sim.target = Math.max(0, Math.min(+v, c.h_max_cm));
  if (speed) S.sim.speed = speed; renderSim(); };
$('#simToggle').onclick = () => guard(() => S.sim.running ? simStop() : simStart());
$$('[data-delta]').forEach(b => b.onclick = () => guard(async () => { await simStart(); setTarget(S.sim.target + +b.dataset.delta); }));
$('#targetRange').oninput = e => $('#targetVal').textContent = fmt(+e.target.value);
$('#targetRange').onchange = e => guard(async () => { await simStart(); setTarget(e.target.value); });
$('#speedSel').onchange = e => { S.sim.speed = +e.target.value; };
$$('[data-scn]').forEach(b => b.onclick = () => guard(async () => {
  await simStart(); const c = cfgOf(CFG.simDevice);
  ({ banjir: () => setTarget(c.th_bahaya + 5, 8), surut: () => setTarget(c.th_waspada - 3, 4), normal: () => setTarget(5, 12) })[b.dataset.scn]();
}));
$('#glitchChk').onchange = e => S.sim.glitches = e.target.checked;
$('#simReset').onclick = () => guard(async () => {
  if (!confirm('Hapus semua data dan peringatan node simulasi?')) return;
  const was = S.sim.running; simStop();
  await FB.patch('', { [`readings/${CFG.simDevice}`]: null, [`alerts/${CFG.simDevice}`]: null, [`devices/${CFG.simDevice}/latest`]: null });
  S.sim.level = S.sim.target = 5; S.sim.started = true;
  if (isSim(S.device)) await selectDevice(S.device);
  if (was) simStart();
  toast('Data simulasi dihapus', 'Node simulasi dimulai dari awal.');
});
/* Data historis SIMULASI 8 jam (langkah 5 detik) untuk melatih model AI. */
$('#aiBackfill').onclick = () => guard(async () => {
  if (!confirm('Data simulasi saat ini akan dihapus lalu diganti data historis SIMULASI 8 jam (untuk melatih model AI). Lanjutkan?')) return;
  const id = CFG.simDevice, was = S.sim.running; simStop(); await ensureSimDevice();
  const c = cfgOf(id), stepS = 5, n = 8 * 3600 / stepS, levels = SIM.hydrograph(n, stepS, Date.now() % 1000);
  const t0 = Date.now() - n * stepS * 1000 - 30000, st = L.newState(), rand = SIM.rng(1);
  const prog = $('#aiProg'), bar = prog.firstElementChild; prog.hidden = false;
  $('#aiMsg').textContent = 'Menghapus data simulasi lama…';
  await FB.patch('', { [`readings/${id}`]: null, [`alerts/${id}`]: null });
  let chunk = {}, cnt = 0, last = null;
  for (let i = 0; i < n; i++) {
    const r = L.step(st, c, t0 + i * stepS * 1000, SIM.sensorReading(levels[i], c.d0_cm, rand, true));
    Object.assign(chunk, recordBody(id, r, { rssi: -58, latest: false, telegram: 'off' })); cnt++; last = r;
    if (cnt === 800 || i === n - 1) {
      await FB.patch('', chunk); chunk = {}; cnt = 0;
      bar.style.width = `${Math.round((i + 1) / n * 100)}%`; $('#aiMsg').textContent = `Mengisi data historis simulasi… ${Math.round((i + 1) / n * 100)}%`;
    }
  }
  await FB.patch('', recordBody(id, last, { rssi: -58, telegram: 'off' }));
  S.sim.st = st; S.sim.level = S.sim.target = Math.max(0, levels[n - 1]); S.sim.started = true;
  prog.hidden = true; $('#aiMsg').textContent = 'Data historis simulasi selesai diisi. Model dilatih ulang.';
  if (isSim(S.device)) await selectDevice(id);
  if (was) { S.sim.running = false; await simStart(); }
});

/* ---------------------------------------------------------------- Prediksi AI */
const ETA_METHOD = { lintasan_prediksi: 'dari lintasan prediksi', ekstrapolasi: 'ekstrapolasi tren', sudah_bahaya: 'sudah ≥ ambang' };
function buildAiCharts() {
  S.aiChart?.destroy(); S.aiCmp?.destroy();
  const grid = cssVar('--border');
  S.aiChart = new Chart($('#aiChart'), { type: 'line', data: { datasets: [
    { label: 'Aktual (terfilter)', data: [], borderColor: '#1d6fd6', borderWidth: 2, pointRadius: 0, tension: .2 },
    { label: 'Batas atas', data: [], borderColor: 'transparent', pointRadius: 0, fill: false },
    { label: 'Selang 95 %', data: [], borderColor: 'transparent', backgroundColor: 'rgba(249,115,22,.15)', pointRadius: 0, fill: '-1' },
    { label: 'Prediksi AI', data: [], borderColor: '#f97316', borderDash: [6, 4], borderWidth: 2, pointRadius: 4, pointBackgroundColor: '#f97316' },
    { label: 'Waspada', data: [], borderColor: COLORS[1], borderDash: [4, 4], borderWidth: 1.2, pointRadius: 0 },
    { label: 'Siaga', data: [], borderColor: COLORS[2], borderDash: [4, 4], borderWidth: 1.2, pointRadius: 0 },
    { label: 'Bahaya', data: [], borderColor: COLORS[3], borderDash: [4, 4], borderWidth: 1.2, pointRadius: 0 },
  ] }, options: { animation: false, maintainAspectRatio: false, parsing: false,
    scales: { x: xScale(), y: { min: 0, grid: { color: grid }, title: { display: true, text: 'cm' } } },
    plugins: { legend: { labels: { boxWidth: 12, filter: i => i.text !== 'Batas atas' } }, tooltip } } });
  S.aiCmp = new Chart($('#aiCmpChart'), { type: 'line', data: { datasets: [
    { label: 'Aktual', data: [], borderColor: '#1d6fd6', borderWidth: 2, pointRadius: 0 },
    { label: 'Prediksi', data: [], borderColor: '#f97316', borderDash: [6, 4], borderWidth: 2, pointRadius: 0 },
  ] }, options: { animation: false, maintainAspectRatio: false, parsing: false,
    scales: { x: xScale(), y: { grid: { color: grid } } }, plugins: { legend: { labels: { boxWidth: 12 } }, tooltip } } });
}
const validPts = (from = 0) => S.buf.filter(r => r.h !== null && r.t >= from).map(r => [r.t, r.h]);
async function openAI() {
  if (!S.aiChart) buildAiCharts();
  if (!S.aiModel || S.aiFor !== S.device) await trainAI();
  else renderAI();
}
async function trainAI() {
  const id = S.device;
  $('#aiMsg').textContent = 'Memuat data riwayat (maks. 12 jam) dari Firebase…';
  await ensureLoaded(Date.now() - 12 * 3600000);
  if (id !== S.device) return;
  $('#aiMsg').textContent = 'Melatih dan membandingkan model…';
  await new Promise(r => setTimeout(r, 30));
  const t0 = performance.now();
  S.aiModel = AI.train(validPts(Date.now() - 12 * 3600000)); S.aiFor = id;
  $('#aiMsg').textContent = `Model dilatih di browser dalam ${fmt((performance.now() - t0) / 1000, 1)} detik. Model terpilih: ${AI.NAMES[S.aiModel.selected]}.`;
  renderAI();
}
function renderAI() {
  if (activeTab() !== 'ai' || !S.aiModel || !S.aiChart) return;
  const m = S.aiModel, c = cfgOf(), now = Date.now();
  const recent = validPts(now - 40 * 60000), f = AI.forecast(m, recent, c);
  const card = (label, value, sub, color) => `<div class="card kpi"><div class="kpi-label">${label}</div><div class="kpi-value" style="${color ? 'color:' + color : ''}">${value}</div><div class="kpi-sub">${sub}</div></div>`;
  $('#aiPredCards').innerHTML = f ? f.preds.map(p => card(`Prediksi +${p.h} menit`, `${fmt(p.level)}<small> cm</small>`,
      `<span class="badge ${STAT[p.status]}" style="background:${COLORS[p.status]}">${LABEL[p.status]}</span> · ${fmt(p.lower)} sampai ${fmt(p.upper)} cm`)).join('') +
      card('Prediksi risiko (30 mnt)', LABEL[f.risk], 'status terburuk dalam 30 menit', COLORS[f.risk]) +
      card('ETA Bahaya (AI)', f.eta == null ? 'Tidak naik' : f.eta === 0 ? 'Tercapai' : `${fmt(f.eta, 1)} mnt`,
        f.etaMethod ? ETA_METHOD[f.etaMethod] : 'lintasan tidak memotong ambang', f.eta != null && f.eta <= 10 ? COLORS[3] : '')
    : '<div class="card" style="grid-column:1/-1">Menunggu data untuk prediksi (minimal 3 data valid dalam 40 menit terakhir)…</div>';
  $('#aiModelLabel').textContent = f ? 'model: ' + f.label : '';
  const ds = S.aiChart.data.datasets;
  ds[0].data = thin(validPts(now - 30 * 60000).map(([x, y]) => ({ x, y })).flatMap((p, i, a) => i && p.x - a[i - 1].x > 60000 ? [{ x: p.x - 1, y: null }, p] : [p]));
  if (f) {
    const b = { x: f.baseT, y: f.base };
    ds[3].data = [b, ...f.preds.map(p => ({ x: p.t, y: p.level }))];
    ds[1].data = [b, ...f.preds.map(p => ({ x: p.t, y: p.upper }))];
    ds[2].data = [b, ...f.preds.map(p => ({ x: p.t, y: p.lower }))];
  } else ds[1].data = ds[2].data = ds[3].data = [];
  const xs = [...ds[0].data, ...ds[3].data].map(p => p.x);
  if (xs.length) {
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    [c.th_waspada, c.th_siaga, c.th_bahaya].forEach((v, i) => ds[4 + i].data = [{ x: x0, y: v }, { x: x1, y: v }]);
    S.aiChart.options.scales.y.max = Math.ceil(Math.max(c.th_bahaya + 5, ...[...ds[0].data, ...ds[1].data].map(p => p.y || 0)) / 5) * 5;
  }
  S.aiChart.update('none');
  const bt = AI.backtest(m, validPts(now - (60 + S.aiH + 12) * 60000), S.aiH, 60);
  const gaps = pts => pts.flatMap((p, i) => i && p.x - pts[i - 1].x > 60000 ? [{ x: p.x - 1, y: null }, p] : [p]);
  S.aiCmp.data.datasets[0].data = gaps(bt.points.map(p => ({ x: p.t, y: p.actual })));
  S.aiCmp.data.datasets[1].data = gaps(bt.points.map(p => ({ x: p.t, y: p.pred })));
  S.aiCmp.update('none');
  $('#aiLiveMae').textContent = bt.mae != null ? `MAE horizon ${S.aiH} menit pada 60 menit terakhir: ${fmt(bt.mae, 2)} cm (${bt.points.length} titik; prediksi dibuat ${S.aiH} menit sebelum titik aktual).`
    : `Belum ada data yang cukup untuk membandingkan prediksi ${S.aiH} menit dengan nilai aktual.`;
  const inf = m.info;
  $('#aiModelInfo').innerHTML = [['Model terpilih', AI.NAMES[m.selected]], ['Dilatih', tm(m.trained_at)],
    ['Data latih', `${fmt(inf.data_hours, 1)} jam · ${inf.n_rows} baris (grid 30 detik)`],
    ['Evaluasi', inf.folds ? `validasi silang ${inf.folds} fold · ${inf.n_test} baris uji` : 'belum (butuh data sekitar 3,6 jam)']]
    .map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');
  const rows = Object.entries(m.metrics);
  $('#aiMetrics').innerHTML = rows.length ? rows.map(([k, v]) => `<tr class="${k === m.selected ? 'sel' : ''}"><td>${esc(AI.NAMES[k])}${k === m.selected ? ' ✓' : ''}</td>${AI.HORIZONS.map(h => `<td>${fmt(v[h].mae, 2)}</td>`).join('')}</tr>`).join('')
    : '<tr><td colspan="5" class="muted">Belum ada evaluasi (butuh data ≥ 30 menit).</td></tr>';
  $('#aiNote').textContent = (inf.note ? inf.note + ' ' : '') + 'MAE (cm) dari validasi silang deret waktu: tiap fold diuji pada data setelah data latihnya.';
  $('#aiBackfill').hidden = !isSim(S.device);
  // anomali 1 jam terakhir
  const hour = S.buf.filter(r => r.t >= now - 3600000), an = hour.filter(r => r.a);
  const by = {}; an.forEach(r => by[r.a] = (by[r.a] || 0) + 1);
  $('#aiAnom').innerHTML = `<b>${an.length}</b> dari ${hour.length} pembacaan ditandai anomali (${hour.length ? fmt(100 * an.length / hour.length, 1) : 0}%).` +
    (an.length ? '<br>' + Object.entries(by).map(([t, n]) => `${esc(ANOM[t] || t)}: <b>${n}</b>`).join(' · ') : '') +
    '<br><span class="muted">Metode: aturan fisik (timeout, rentang, laju maksimum) dan Hampel filter (median ± k·MAD).</span>';
  $('#aiAnomList').innerHTML = an.slice(-10).reverse().map(r => `<li><span class="bar" style="background:#dc2626"></span><div><div class="t" style="font-size:12.5px">${esc(ANOM[r.a] || r.a)}</div>
    <div class="meta">${tm(r.t)} · jarak ${fmt(r.d, 2)} cm${r.hr != null ? ' · tinggi ' + fmt(r.hr, 2) + ' cm' : ''}</div></div></li>`).join('');
}
setInterval(renderAI, 10000);
$$('#aiHorizonSeg button').forEach(b => b.onclick = () => { $$('#aiHorizonSeg button').forEach(x => x.classList.toggle('active', x === b)); S.aiH = +b.dataset.h; renderAI(); });
$('#aiTrain').onclick = () => trainAI();

/* ---------------------------------------------------------------- mulai */
(function boot() {
  buildCharts(); renderAdmin();
  if (!configured) { renderState(); return; }
  let first = true;
  FB.stream('devices', data => { onDevices(data); if (first) { first = false; if (!S.device) renderDeviceList(); } },
    ok => { if (!ok) $('#kConnSub').textContent = 'koneksi ke Firebase terputus, menyambung ulang…'; });
  setTimeout(() => { if (!S.device) renderDeviceList(); }, 3000);
})();
