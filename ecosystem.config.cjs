// pm2 start ecosystem.config.cjs   (wa-gateway, wa-dispatch, dispatch-waker, wa-admin = web login in front of the UIs)
const fs = require('fs');
const path = require('path');
// Windows: Avast/AVG membuka HTTPS dengan sertifikatnya sendiri. Tanpa ini Node menolak koneksi ke WhatsApp
// ("unable to verify the first certificate") kalau pm2 dinyalakan dari terminal / autostart yang tidak punya variabelnya.
const PD = process.env.ProgramData || 'C:\\ProgramData';
const ca = process.env.NODE_EXTRA_CA_CERTS || (process.platform === 'win32' ? [path.join(PD, 'Avast Software', 'Avast', 'wscert.pem'), path.join(PD, 'AVG', 'Antivirus', 'wscert.pem')].find(f => fs.existsSync(f)) : '');
const tls = ca ? { NODE_EXTRA_CA_CERTS: ca } : {};
const data = i => path.join(__dirname, 'data', i);
const base = { cwd: __dirname, merge_logs: true, time: true, autorestart: true, max_restarts: 50, restart_delay: 5000 };
module.exports = {
  apps: [
    { ...base, name: 'wa-gateway', script: 'core/server.js', env: { ...tls, WA_DATA: data('gateway') },
      out_file: path.join(data('gateway'), 'logs', 'listener.out'), error_file: path.join(data('gateway'), 'logs', 'listener.out') },
    { ...base, name: 'wa-dispatch', script: 'core/server.js', env: { ...tls, WA_DATA: data('dispatch') },
      out_file: path.join(data('dispatch'), 'logs', 'listener.out'), error_file: path.join(data('dispatch'), 'logs', 'listener.out') },
    { ...base, name: 'dispatch-waker', script: 'waker/waker.js', env: { ...tls, WA_DATA: data('dispatch') },
      out_file: path.join(data('dispatch'), 'logs', 'waker.out'), error_file: path.join(data('dispatch'), 'logs', 'waker.out') },
    { ...base, name: 'wa-admin', script: 'core/admin.js', env: { ...tls, WA_DATA: data('admin') },
      out_file: path.join(data('admin'), 'admin.out'), error_file: path.join(data('admin'), 'admin.out') },
  ],
};
