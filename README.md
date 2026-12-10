# Flood EWS Cloud

Monitoring dan peringatan dini banjir berbasis IoT yang **tidak berjalan di localhost**.

```
HC-SR04 → ESP32 DevKit V1 ──HTTPS──► Firebase Realtime Database ◄──HTTPS/stream── Dashboard (GitHub Pages)
              │                                                                   (grafik, klasifikasi, AI)
              └──HTTPS──► Telegram Bot API
```

| Bagian | Teknologi |
|---|---|
| Node sensor | ESP32 DevKit V1 + HC-SR04. Validasi, filter, laju, ETA, dan klasifikasi dihitung di ESP32 (edge) |
| Server / database | Firebase Realtime Database (Google Cloud, layanan BaaS, paket gratis Spark) |
| Autentikasi | Firebase Authentication (email/password) untuk ESP32 dan admin |
| Dashboard | Situs statis (HTML, CSS, JavaScript, Chart.js) di GitHub Pages |
| AI | Berjalan di browser: Persistence, Linear Trend, Linear Regression (Ridge), Random Forest |
| Notifikasi | Telegram, dikirim langsung oleh ESP32 saat status berubah |

## 1. Siapkan Firebase (sekali saja)

1. Buka https://console.firebase.google.com → **Add project** (Google Analytics boleh dimatikan).
2. **Build → Realtime Database → Create database**, lokasi `Singapore (asia-southeast1)`, mode **locked**.
3. Tab **Rules**: tempel isi `database.rules.json`, lalu **Publish**. Jika email akun Anda berbeda, ganti dua email di rules.
4. **Build → Authentication → Get started → Email/Password → Enable**.
5. Tab **Users → Add user**, buat dua akun:
   - `admin@floodews.id` (untuk dashboard)
   - `esp32@floodews.id` (untuk ESP32)
6. **Project settings (ikon gerigi) → General → Your apps → ikon `</>`** (Web), beri nama, tanpa Hosting. Salin `apiKey`.
   URL database terlihat di halaman Realtime Database (contoh `https://flood-ews-xxxx-default-rtdb.asia-southeast1.firebasedatabase.app`).

## 2. Dashboard di GitHub Pages

1. Isi `js/config.js` dengan `apiKey` dan `databaseURL`.
2. Buat repository baru di GitHub (Public), unggah seluruh isi folder ini (tanpa folder `firmware` juga boleh).
3. **Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch: main / (root) → Save**.
4. Setelah 1 sampai 2 menit, dashboard tersedia di `https://USERNAME.github.io/NAMA-REPO/`.

Siapa pun dengan tautan dapat melihat dashboard. Mengubah pengaturan dan menjalankan simulasi memerlukan **Masuk admin**.

## 3. Firmware ESP32

1. Arduino IDE → Boards Manager → pasang **esp32 by Espressif Systems**. Board: **ESP32 Dev Module**. Tidak perlu library tambahan.
2. Di folder `firmware/flood_node/`, salin `secrets.example.h` menjadi `secrets.h`, lalu isi Wi-Fi, `apiKey`, URL database, akun ESP32, token bot, dan chat ID Telegram.
3. Wiring: VCC → 3V3, GND → GND, TRIG → GPIO5, ECHO → GPIO18. Karena sensor dicatu 3,3 V, sinyal ECHO juga 3,3 V sehingga aman untuk ESP32 tanpa resistor pembagi tegangan.
4. Upload, buka Serial Monitor 115200. Tampilan normal:
   ```
   [WiFi] terhubung, IP 192.168.x.x
   [NTP] sinkronisasi waktu OK
   [Firebase] login berhasil
   d=35.12 cm h=9.88 cm r=0.02 NORMAL [ok] -> Firebase HTTP 200
   ```
   ESP32 cukup terhubung ke Wi-Fi yang memiliki internet (boleh hotspot HP). Dashboard otomatis berpindah ke perangkat `[SENSOR] node-01` begitu data pertama masuk.

`secrets.h` tercantum di `.gitignore` sehingga tidak ikut terunggah ke GitHub.

## 4. Mode simulasi (tanpa perangkat)

Pilih `[SIMULASI] sim-01`, masuk admin, lalu **Mulai simulasi**. Node virtual berjalan di browser admin, menulis ke Firebase dengan format yang sama seperti ESP32, dan selalu ditandai **SIMULASI**. Tombol **Isi data historis simulasi (8 jam)** di halaman Prediksi AI mengisi data latih untuk model AI.
Telegram untuk node simulasi memakai token yang disimpan di browser admin (halaman Perangkat & Pengaturan).

## Struktur data Firebase

```
devices/<id>/latest            pembacaan terakhir (dipantau dashboard secara real-time)
devices/<id>/config            threshold, kalibrasi, interval (diubah dari dashboard, dibaca ESP32 tiap 30 detik)
devices/<id>/info              nama dan jenis perangkat
readings/<id>/<waktu_ms>       riwayat {d, hr, h, r, e, s, v, a}
alerts/<id>/<waktu_ms>         riwayat perubahan status dan hasil kirim Telegram
```

## Uji lokal

`js/logic.js` dan `firmware/flood_node/flood_logic.h` menghasilkan validitas, ketinggian, laju, dan status yang identik dengan sistem versi sebelumnya pada 1.019 data nyata.
