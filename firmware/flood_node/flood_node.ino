/*
  Flood EWS Cloud - ESP32 DevKit V1 + HC-SR04 + Firebase Realtime Database + Telegram

  Alur: HC-SR04 -> ESP32 (validasi, filter, laju, klasifikasi) -> Firebase RTDB (HTTPS REST)
        -> dashboard web (GitHub Pages). Perubahan status dikirim langsung ke Telegram.

  WIRING
    HC-SR04 VCC  -> 3V3   (sensor dicatu 3,3 V sehingga ECHO juga 3,3 V, aman untuk ESP32)
    HC-SR04 GND  -> GND
    HC-SR04 TRIG -> GPIO5
    HC-SR04 ECHO -> GPIO18
    LED status   -> LED bawaan GPIO2

  Board Arduino IDE: "ESP32 Dev Module" (core "esp32 by Espressif"). Tidak perlu library tambahan.
  Isi kredensial di secrets.h (salin dari secrets.example.h).
*/
#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <time.h>
#include <sys/time.h>
#include "secrets.h"
#include "flood_logic.h"

const char* FW_VERSION = "esp32-cloud-1.0";
const uint8_t PIN_TRIG = 5, PIN_ECHO = 18, PIN_LED = 2;
const float TEMP_C = 28.0;
const uint8_t PINGS = 7;
const unsigned long ECHO_TIMEOUT_US = 30000;
const unsigned long CONFIG_EVERY_MS = 30000;

FloodConfig cfg;
FloodLogic logic;
WiFiClientSecure fbClient;                 // koneksi Firebase dipakai ulang (keep-alive)
String idToken;
unsigned long tokenAt = 0, lastSend = 0, lastConfig = 0;
bool cloudOk = false;

// ------------------------------------------------------------------ util
double nowMs() { struct timeval tv; gettimeofday(&tv, nullptr); return tv.tv_sec * 1000.0 + tv.tv_usec / 1000; }

float jsonNum(const String& body, const char* key, float fallback) {
  String k = String("\"") + key + "\":";
  int i = body.indexOf(k);
  if (i < 0) return fallback;
  i += k.length();
  while (i < (int)body.length() && body[i] == ' ') i++;
  if (body.startsWith("null", i)) return fallback;
  if (body.startsWith("true", i)) return 1;
  if (body.startsWith("false", i)) return 0;
  return body.substring(i).toFloat();
}

String jsonStr(const String& body, const char* key) {
  String k = String("\"") + key + "\":";
  int i = body.indexOf(k);
  if (i < 0) return "";
  i = body.indexOf('"', i + k.length());
  int j = body.indexOf('"', i + 1);
  return (i < 0 || j < 0) ? "" : body.substring(i + 1, j);
}

String num(bool has, float v, int dec = 2) { return has ? String(v, dec) : String("null"); }
String q(const char* s) { return s ? String("\"") + s + "\"" : String("null"); }

// ------------------------------------------------------------------ sensor
float readEchoUs() {
  digitalWrite(PIN_TRIG, LOW);  delayMicroseconds(3);
  digitalWrite(PIN_TRIG, HIGH); delayMicroseconds(10);
  digitalWrite(PIN_TRIG, LOW);
  return (float)pulseIn(PIN_ECHO, HIGH, ECHO_TIMEOUT_US);
}

float medianEchoUs(uint8_t& validCount) {
  float v[PINGS]; validCount = 0;
  for (uint8_t i = 0; i < PINGS; i++) {
    float e = readEchoUs();
    if (e > 0) v[validCount++] = e;
    delay(60);
  }
  if (!validCount) return 0;
  for (uint8_t i = 1; i < validCount; i++) { float k = v[i]; int j = i - 1; while (j >= 0 && v[j] > k) { v[j + 1] = v[j]; j--; } v[j + 1] = k; }
  return (validCount % 2) ? v[validCount / 2] : (v[validCount / 2 - 1] + v[validCount / 2]) / 2.0;
}

float echoToCm(float us) { return us * ((331.3 + 0.606 * TEMP_C) * 100.0 / 1e6) / 2.0; }

// ------------------------------------------------------------------ LED
void updateLed() {
  unsigned long t = millis(); bool on;
  if (!cloudOk) { unsigned long p = t % 2000; on = (p < 80) || (p > 200 && p < 280); }
  else if (logic.status == 0) on = (t % 3000) < 60;
  else if (logic.status == 1) on = (t % 1000) < 500;
  else if (logic.status == 2) on = (t % 250) < 125;
  else on = true;
  digitalWrite(PIN_LED, on ? HIGH : LOW);
}

// ------------------------------------------------------------------ Wi-Fi & waktu
void ensureWifi() {
  if (WiFi.status() == WL_CONNECTED) return;
  Serial.printf("[WiFi] menghubungkan ke %s", WIFI_SSID);
  WiFi.mode(WIFI_STA); WiFi.setSleep(false); WiFi.begin(WIFI_SSID, WIFI_PASS);
  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 15000) { cloudOk = false; updateLed(); delay(100); Serial.print('.'); }
  if (WiFi.status() == WL_CONNECTED) Serial.printf("\n[WiFi] terhubung, IP %s, RSSI %d dBm\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
  else Serial.println("\n[WiFi] gagal, coba lagi");
}

void syncTime() {
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  Serial.print("[NTP] sinkronisasi waktu");
  for (int i = 0; i < 40 && time(nullptr) < 1700000000; i++) { delay(250); Serial.print('.'); }
  Serial.printf(" %s\n", time(nullptr) > 1700000000 ? "OK" : "gagal");
}

// ------------------------------------------------------------------ Firebase
bool firebaseLogin() {
  WiFiClientSecure c; c.setInsecure();
  HTTPClient http; http.setTimeout(10000);
  String url = String("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=") + FIREBASE_API_KEY;
  if (!http.begin(c, url)) return false;
  http.addHeader("Content-Type", "application/json");
  int code = http.POST(String("{\"email\":\"") + FIREBASE_EMAIL + "\",\"password\":\"" + FIREBASE_PASSWORD + "\",\"returnSecureToken\":true}");
  String body = http.getString(); http.end();
  if (code != 200) { Serial.printf("[Firebase] login gagal (HTTP %d) %s\n", code, body.substring(0, 160).c_str()); return false; }
  idToken = jsonStr(body, "idToken"); tokenAt = millis();
  Serial.println("[Firebase] login berhasil");
  return idToken.length() > 0;
}

int firebaseRequest(const char* method, const String& path, const String& body, String* resp = nullptr) {
  if (idToken.isEmpty() || millis() - tokenAt > 50UL * 60 * 1000) firebaseLogin();   // token berlaku 60 menit
  for (int attempt = 0; attempt < 2; attempt++) {
    HTTPClient http; http.setReuse(true); http.setTimeout(10000);
    String url = String(FIREBASE_DB_URL) + path + ".json?auth=" + idToken;
    if (!http.begin(fbClient, url)) return -1;
    http.addHeader("Content-Type", "application/json");
    int code = strcmp(method, "GET") == 0 ? http.GET() : http.sendRequest(method, body);
    if (resp) *resp = http.getString(); else http.getString();
    http.end();
    if (code == 401 && attempt == 0) { firebaseLogin(); continue; }
    return code;
  }
  return -1;
}

String configJson() {
  char b[520];
  snprintf(b, sizeof b,
    "{\"interval_s\":%.1f,\"d0_cm\":%.2f,\"a\":%.4f,\"b\":%.2f,\"blind_cm\":%.1f,\"h_max_cm\":%.1f,"
    "\"th_waspada\":%.1f,\"th_siaga\":%.1f,\"th_bahaya\":%.1f,\"hysteresis_cm\":%.1f,\"confirm_up\":%d,"
    "\"confirm_down\":%d,\"rate_waspada\":%.2f,\"rate_siaga\":%.2f,\"eta_critical_min\":%.1f,"
    "\"filter_window\":%d,\"rate_window_s\":%.0f,\"max_rate\":%.1f,\"hampel_k\":%.2f,\"telegram_enabled\":%s}",
    cfg.interval_s, cfg.d0_cm, cfg.a, cfg.b, cfg.blind_cm, cfg.h_max_cm, cfg.th_waspada, cfg.th_siaga,
    cfg.th_bahaya, cfg.hysteresis_cm, cfg.confirm_up, cfg.confirm_down, cfg.rate_waspada, cfg.rate_siaga,
    cfg.eta_critical_min, cfg.filter_window, cfg.rate_window_s, cfg.max_rate, cfg.hampel_k,
    cfg.telegram_enabled ? "true" : "false");
  return b;
}

// Pengaturan diubah dari dashboard -> dibaca ESP32 tiap 30 detik
void loadConfig() {
  String body;
  int code = firebaseRequest("GET", String("/devices/") + DEVICE_ID + "/config", "", &body);
  if (code != 200) return;
  if (body == "null") { firebaseRequest("PUT", String("/devices/") + DEVICE_ID + "/config", configJson()); return; }
  cfg.interval_s = jsonNum(body, "interval_s", cfg.interval_s);
  cfg.d0_cm = jsonNum(body, "d0_cm", cfg.d0_cm);          cfg.a = jsonNum(body, "a", cfg.a);
  cfg.b = jsonNum(body, "b", cfg.b);                      cfg.blind_cm = jsonNum(body, "blind_cm", cfg.blind_cm);
  cfg.h_max_cm = jsonNum(body, "h_max_cm", cfg.h_max_cm);
  cfg.th_waspada = jsonNum(body, "th_waspada", cfg.th_waspada);
  cfg.th_siaga = jsonNum(body, "th_siaga", cfg.th_siaga); cfg.th_bahaya = jsonNum(body, "th_bahaya", cfg.th_bahaya);
  cfg.hysteresis_cm = jsonNum(body, "hysteresis_cm", cfg.hysteresis_cm);
  cfg.confirm_up = (int)jsonNum(body, "confirm_up", cfg.confirm_up);
  cfg.confirm_down = (int)jsonNum(body, "confirm_down", cfg.confirm_down);
  cfg.rate_waspada = jsonNum(body, "rate_waspada", cfg.rate_waspada);
  cfg.rate_siaga = jsonNum(body, "rate_siaga", cfg.rate_siaga);
  cfg.eta_critical_min = jsonNum(body, "eta_critical_min", cfg.eta_critical_min);
  cfg.filter_window = (int)jsonNum(body, "filter_window", cfg.filter_window);
  cfg.rate_window_s = jsonNum(body, "rate_window_s", cfg.rate_window_s);
  cfg.max_rate = jsonNum(body, "max_rate", cfg.max_rate);
  cfg.hampel_k = jsonNum(body, "hampel_k", cfg.hampel_k);
  cfg.telegram_enabled = jsonNum(body, "telegram_enabled", cfg.telegram_enabled ? 1 : 0) > 0.5f;
  if (cfg.interval_s < 1) cfg.interval_s = 1;
}

// ------------------------------------------------------------------ Telegram
const char* LABEL[4] = {"Normal", "Waspada", "Siaga", "Bahaya"};
const char* ICON[4] = {"\xF0\x9F\x9F\xA2", "\xF0\x9F\x9F\xA1", "\xF0\x9F\x9F\xA0", "\xF0\x9F\x94\xB4"};

String sendTelegram(const FloodResult& r) {
  if (!cfg.telegram_enabled || strlen(TELEGRAM_BOT_TOKEN) < 10) return "off";
  time_t tt = (time_t)(r.t / 1000) + 7 * 3600; struct tm tm; gmtime_r(&tt, &tm);
  char waktu[32]; strftime(waktu, sizeof waktu, "%Y-%m-%d %H:%M:%S", &tm);
  bool up = r.status > r.prev;
  String text = String(ICON[r.status]) + " <b>Status " + (up ? "naik" : "turun") + " menjadi " + LABEL[r.status] + "</b>\n" +
    "Perangkat: " + DEVICE_ID + "\nWaktu: " + waktu + " WIB\n" +
    "Ketinggian air: <b>" + String(r.h, 1) + " cm</b>\n" +
    (r.has_rate ? "Laju: " + String(r.rate >= 0 ? "+" : "") + String(r.rate, 2) + " cm/menit\n" : "") +
    (r.has_eta ? (r.eta == 0 ? String("Estimasi ke Bahaya: sudah tercapai\n") : "Estimasi ke Bahaya: " + String(r.eta, 1) + " menit\n") : "") +
    "Pemicu: " + r.reason;
  text.replace("\"", "'"); text.replace("\n", "\\n");
  WiFiClientSecure c; c.setInsecure();
  HTTPClient http; http.setTimeout(8000);
  if (!http.begin(c, String("https://api.telegram.org/bot") + TELEGRAM_BOT_TOKEN + "/sendMessage")) return "gagal";
  http.addHeader("Content-Type", "application/json");
  int code = http.POST(String("{\"chat_id\":\"") + TELEGRAM_CHAT_ID + "\",\"parse_mode\":\"HTML\",\"text\":\"" + text + "\"}");
  http.end();
  Serial.printf("[Telegram] HTTP %d\n", code);
  return code == 200 ? "ok" : "gagal";
}

// ------------------------------------------------------------------ siklus utama
void measureAndSend() {
  uint8_t valid; float echo = medianEchoUs(valid);
  bool hasD = echo > 0; float d = hasD ? echoToCm(echo) : 0;
  double t = nowMs();
  FloodResult r = logic.step(cfg, t, hasD, d);
  String key = String((unsigned long long)t);
  String tg = r.changed ? sendTelegram(r) : "";

  String pend = r.pending >= 0 ? q(FLOOD_STATUS[r.pending]) : String("null");
  String latest = String("{\"t\":") + key + ",\"st\":{\".sv\":\"timestamp\"}" +
    ",\"distance_cm\":" + num(hasD, d) + ",\"level_raw_cm\":" + num(r.has_hr, r.hr) +
    ",\"level_cm\":" + num(r.has_h, r.h) + ",\"rate_cm_min\":" + num(r.has_rate, r.rate, 3) +
    ",\"eta_min\":" + num(r.has_eta, r.eta, 1) + ",\"status\":\"" + FLOOD_STATUS[r.status] + "\",\"status_code\":" + r.status +
    ",\"reason\":" + (r.valid ? q(r.reason) : String("null")) + ",\"valid\":" + (r.valid ? "true" : "false") +
    ",\"validity\":\"" + r.validity + "\",\"anomaly\":" + q(r.anomaly) + ",\"pending\":" + pend +
    ",\"pending_count\":" + r.pending_count + ",\"valid_pings\":" + valid + ",\"rssi\":" + WiFi.RSSI() +
    ",\"fw\":\"" + FW_VERSION + "\",\"ip\":\"" + WiFi.localIP().toString() + "\",\"source\":\"sensor\",\"interval_s\":" + String(cfg.interval_s, 1) + "}";
  String reading = String("{\"t\":") + key + ",\"d\":" + num(hasD, d) + ",\"hr\":" + num(r.has_hr, r.hr) +
    ",\"h\":" + num(r.has_h, r.h) + ",\"r\":" + num(r.has_rate, r.rate, 3) + ",\"e\":" + num(r.has_eta, r.eta, 1) +
    ",\"s\":" + r.status + ",\"v\":\"" + r.validity + "\",\"a\":" + q(r.anomaly) + ",\"rs\":" + WiFi.RSSI() + "}";
  String body = String("{\"devices/") + DEVICE_ID + "/latest\":" + latest +
                ",\"readings/" + DEVICE_ID + "/" + key + "\":" + reading;
  if (r.changed) {
    body += String(",\"alerts/") + DEVICE_ID + "/" + key + "\":{\"t\":" + key + ",\"kind\":\"status_change\",\"status\":\"" +
      FLOOD_STATUS[r.status] + "\",\"prev\":\"" + FLOOD_STATUS[r.prev] + "\",\"level\":" + num(r.has_h, r.h) +
      ",\"rate\":" + num(r.has_rate, r.rate, 3) + ",\"eta\":" + num(r.has_eta, r.eta, 1) + ",\"reason\":" + q(r.reason) +
      ",\"source\":\"sensor\",\"telegram\":\"" + tg + "\"}";
  }
  body += "}";
  int code = firebaseRequest("PATCH", "", body);
  cloudOk = code == 200;
  Serial.printf("d=%s cm h=%s cm r=%s %s [%s] -> Firebase HTTP %d\n", num(hasD, d).c_str(), num(r.has_h, r.h).c_str(),
                num(r.has_rate, r.rate).c_str(), FLOOD_STATUS[r.status], r.validity, code);
}

void setup() {
  Serial.begin(115200); delay(200);
  pinMode(PIN_TRIG, OUTPUT); pinMode(PIN_ECHO, INPUT); pinMode(PIN_LED, OUTPUT);
  digitalWrite(PIN_TRIG, LOW); digitalWrite(PIN_LED, LOW);
  Serial.println("\nFlood EWS Cloud - ESP32 DevKit V1 + HC-SR04");
  fbClient.setInsecure();
  ensureWifi(); syncTime();
  if (firebaseLogin()) {
    loadConfig(); lastConfig = millis();
    String body;   // lanjutkan status terakhir setelah restart
    if (firebaseRequest("GET", String("/devices/") + DEVICE_ID + "/latest/status_code", "", &body) == 200 && body != "null")
      logic.reset(body.toInt());
    firebaseRequest("PATCH", String("/devices/") + DEVICE_ID + "/info",
      String("{\"name\":\"ESP32 ") + DEVICE_ID + "\",\"source\":\"sensor\",\"hw\":\"ESP32 DevKit V1 + HC-SR04\",\"fw\":\"" + FW_VERSION + "\"}");
  }
}

void loop() {
  updateLed();
  if (millis() - lastSend >= (unsigned long)(cfg.interval_s * 1000)) {
    lastSend = millis();
    ensureWifi();
    if (WiFi.status() == WL_CONNECTED) {
      if (millis() - lastConfig > CONFIG_EVERY_MS) { loadConfig(); lastConfig = millis(); }
      measureAndSend();
    } else cloudOk = false;
  }
  delay(5);
}
