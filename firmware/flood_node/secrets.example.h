// Salin file ini menjadi "secrets.h" lalu isi. File secrets.h tidak ikut diunggah ke GitHub.
#pragma once

#define WIFI_SSID      "NAMA_WIFI"
#define WIFI_PASS      "PASSWORD_WIFI"

// Firebase: Project settings > General > Web API Key, dan URL Realtime Database
#define FIREBASE_API_KEY  "AIzaSyD9pGBs-jemcDT8bVvUcmwsaalOIg9NDDA"
#define FIREBASE_DB_URL   "https://flood-ews-bc00d-default-rtdb.asia-southeast1.firebasedatabase.app"
// Akun khusus ESP32 (Authentication > Users > Add user)
#define FIREBASE_EMAIL    "esp32@floodews.id"
#define FIREBASE_PASSWORD "password-esp32"

// Telegram (@BotFather). Kosongkan TELEGRAM_BOT_TOKEN untuk menonaktifkan.
#define TELEGRAM_BOT_TOKEN "123456:ABC..."
#define TELEGRAM_CHAT_ID   "123456789"

#define DEVICE_ID "node-01"
