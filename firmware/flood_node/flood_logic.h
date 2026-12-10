// Flood EWS - logika pengolahan di ESP32 (identik dengan js/logic.js di dashboard).
// h = a(D0 - d) + b, validasi (timeout, zona buta, rentang, Hampel, laju), moving average,
// laju OLS 60 detik, ETA ke Bahaya, klasifikasi risiko dengan eskalasi laju, hysteresis, konfirmasi.
#pragma once
#include <math.h>
#include <stdint.h>
#include <string.h>
#include <stdio.h>

struct FloodConfig {
  float interval_s = 2, d0_cm = 45, a = 1, b = 0, blind_cm = 2.5f, h_max_cm = 40;
  float th_waspada = 10, th_siaga = 20, th_bahaya = 30, hysteresis_cm = 1;
  int confirm_up = 2, confirm_down = 3;
  float rate_waspada = 1, rate_siaga = 3, eta_critical_min = 5;
  int filter_window = 5;
  float rate_window_s = 60, max_rate = 40, hampel_k = 3.5f;
  bool telegram_enabled = true;
};

struct FloodResult {
  double t; float d; bool has_d; float hr; bool has_hr;
  float h; bool has_h; float rate; bool has_rate; float eta; bool has_eta;
  bool valid; const char* validity; const char* anomaly;
  int status, prev; bool changed; char reason[40]; int pending, pending_count;
};

static const char* FLOOD_STATUS[4] = {"NORMAL", "WASPADA", "SIAGA", "BAHAYA"};

template <int N> struct Ring {               // buffer melingkar sederhana
  float v[N]; int n = 0, head = 0;
  void push(float x) { v[head] = x; head = (head + 1) % N; if (n < N) n++; }
  float at(int i) const { return v[(head - n + i + N * 2) % N]; }   // 0 = tertua
};

class FloodLogic {
 public:
  int status = 0, pending = -1, pending_count = 0, streak = 0;
  void reset(int st = 0) { *this = FloodLogic(); status = st; }

  FloodResult step(const FloodConfig& c, double t, bool has_d, float d) {
    FloodResult r; memset(&r, 0, sizeof(r));
    if (has_last_t && t <= last_t) t = last_t + 1;
    if (has_d && !(d > 0)) has_d = false;
    r.t = t; r.d = d; r.has_d = has_d;
    float hr = has_d ? c.a * (c.d0_cm - d) + c.b : 0;
    r.hr = hr; r.has_hr = has_d;
    bool valid = true; const char* validity = "ok"; const char* anomaly = nullptr;
    if (!has_d) { valid = false; validity = "timeout"; anomaly = "sensor_timeout"; }
    else if (d < c.blind_cm) { valid = false; validity = "blind_zone"; anomaly = "blind_zone"; }
    else if (d > c.d0_cm + 5 || hr < -5 || hr > c.h_max_cm + 5) { valid = false; validity = "out_of_range"; anomaly = "out_of_range"; }
    else if (streak < 3) {
      if (raw.n >= 5) {
        int k = raw.n < 7 ? raw.n : 7; float w[7], dev[7];
        for (int i = 0; i < k; i++) w[i] = raw.at(raw.n - k + i);
        float med = median(w, k);
        for (int i = 0; i < k; i++) dev[i] = fabsf(w[i] - med);
        float mad = median(dev, k);
        float sigma = 1.4826f * mad; if (sigma < 0.15f) sigma = 0.15f;
        float score = fabsf(hr - med) / sigma;
        if (score > c.hampel_k && fabsf(hr - med) > 4) { valid = false; validity = "spike"; anomaly = "spike"; }
      }
      if (valid && has_last_valid) {
        double dt_min = (t - last_valid_t) / 60000.0; float jump = fabsf(hr - last_valid_h);
        if (dt_min > 0 && jump / dt_min > c.max_rate && jump > 2) { valid = false; validity = "rate_implausible"; anomaly = "rate_implausible"; }
      }
    }
    if (valid && dist.n >= 40) {
      float mn = 1e9, mx = -1e9;
      for (int i = dist.n - 40; i < dist.n; i++) { float x = dist.at(i); if (x < mn) mn = x; if (x > mx) mx = x; }
      if (mx - mn < 1e-6f) anomaly = "stuck_sensor";
    }
    streak = (!strcmp(validity, "spike") || !strcmp(validity, "rate_implausible")) ? streak + 1 : 0;
    if (has_d && strcmp(validity, "blind_zone") && strcmp(validity, "out_of_range")) { raw.push(hr); dist.push(d); }

    r.prev = status; r.valid = valid; r.validity = validity; r.anomaly = anomaly;
    if (valid) {
      valid_raw.push(hr); has_last_valid = true; last_valid_t = t; last_valid_h = hr;
      int k = c.filter_window < 1 ? 1 : (c.filter_window > valid_raw.n ? valid_raw.n : c.filter_window);
      float s = 0; for (int i = valid_raw.n - k; i < valid_raw.n; i++) s += valid_raw.at(i);
      float h = s / k; r.h = h; r.has_h = true;
      push_filt(t, h, c.rate_window_s);
      r.has_rate = ols_slope(r.rate);
      if (h >= c.th_bahaya) { r.eta = 0; r.has_eta = true; }
      else if (r.has_rate && r.rate > 0.05f) { r.eta = (c.th_bahaya - h) / r.rate; r.has_eta = true; }
      // klasifikasi
      int cur = status, up = level_code(h, c), down = level_code(h + c.hysteresis_cm, c), cand;
      if (up > cur) { cand = up; strcpy(r.reason, "ketinggian"); }
      else if (down < cur) { cand = down; strcpy(r.reason, "ketinggian turun"); }
      else { cand = cur; strcpy(r.reason, "tetap"); }
      float rt = r.has_rate ? r.rate : 0; int trend = 0; char twhy[40] = "";
      if (rt >= c.rate_waspada) { trend = 1; snprintf(twhy, sizeof twhy, "laju %.2f cm/mnt", rt); }
      if (rt >= c.rate_siaga) { int x = cand + 1 < 2 ? cand + 1 : 2; trend = x > 1 ? x : 1; snprintf(twhy, sizeof twhy, "laju %.2f cm/mnt", rt); }
      if (r.has_eta && r.eta > 0 && r.eta <= c.eta_critical_min && trend < 2) { trend = 2; snprintf(twhy, sizeof twhy, "ETA bahaya %.1f mnt", r.eta); }
      if (trend > cand) { cand = trend; strcpy(r.reason, twhy); }
      if (cand == cur) { pending = -1; pending_count = 0; }
      else {
        if (pending == cand) pending_count++; else { pending = cand; pending_count = 1; }
        int need = cand > cur ? c.confirm_up : c.confirm_down;
        if (pending_count >= need) { status = cand; pending = -1; pending_count = 0; r.changed = true; }
      }
    }
    last_t = t; has_last_t = true;
    r.status = status; r.pending = pending; r.pending_count = pending_count;
    return r;
  }

 private:
  Ring<30> raw, valid_raw; Ring<60> dist;
  double ft[64]; float fh[64]; int fn = 0;            // jendela laju (ts, h terfilter)
  double last_t = 0, last_valid_t = 0; float last_valid_h = 0;
  bool has_last_t = false, has_last_valid = false;

  static int level_code(float h, const FloodConfig& c) {
    return h >= c.th_bahaya ? 3 : h >= c.th_siaga ? 2 : h >= c.th_waspada ? 1 : 0;
  }
  static float median(float* a, int n) {
    float s[7]; memcpy(s, a, n * sizeof(float));
    for (int i = 1; i < n; i++) { float k = s[i]; int j = i - 1; while (j >= 0 && s[j] > k) { s[j + 1] = s[j]; j--; } s[j + 1] = k; }
    return (n % 2) ? s[n / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  }
  void push_filt(double t, float h, float win_s) {
    if (fn == 64) { memmove(ft, ft + 1, 63 * sizeof(double)); memmove(fh, fh + 1, 63 * sizeof(float)); fn--; }
    ft[fn] = t; fh[fn] = h; fn++;
    int drop = 0; while (drop < fn && (t - ft[drop]) / 1000.0 > win_s) drop++;
    if (drop) { memmove(ft, ft + drop, (fn - drop) * sizeof(double)); memmove(fh, fh + drop, (fn - drop) * sizeof(float)); fn -= drop; }
  }
  bool ols_slope(float& out) {
    if (fn < 3) return false;
    double t0 = ft[0], tm = 0, hm = 0;
    if ((ft[fn - 1] - t0) / 1000.0 < 10) return false;
    for (int i = 0; i < fn; i++) { tm += (ft[i] - t0) / 1000.0; hm += fh[i]; }
    tm /= fn; hm /= fn;
    double sxx = 0, sxy = 0;
    for (int i = 0; i < fn; i++) { double x = (ft[i] - t0) / 1000.0 - tm; sxx += x * x; sxy += x * (fh[i] - hm); }
    if (sxx == 0) return false;
    out = (float)(sxy / sxx * 60.0); return true;
  }
};
