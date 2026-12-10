/* Konfigurasi dashboard. apiKey dan databaseURL bersifat publik; keamanan data diatur oleh Database Rules. */
window.FLOOD_CONFIG = {
  firebase: {
    apiKey: 'AIzaSyD9pGBs-jemcDT8bVvUcmwsaalOIg9NDDA',
    databaseURL: 'https://flood-ews-bc00d-default-rtdb.asia-southeast1.firebasedatabase.app',
  },
  sensorDevice: 'node-01',   // harus sama dengan DEVICE_ID di firmware ESP32
  simDevice: 'sim-01',       // node virtual untuk mode simulasi
};
