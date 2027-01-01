// Web admin: one login in front of the instance UIs (gateway, dispatch), so they can be reached from outside
// (Cloudflare Tunnel, reverse proxy, Tailscale) without exposing their ports.
//   /login, /logout     password login (scrypt hash in data/admin/.env, set with: node scripts/wizard.mjs admin-password)
//   /password           change that password (asks for the current one; logs out every other device)
//   /                   list of instances
//   /<instance>/...     proxied to 127.0.0.1:<PORT of data/<instance>/.env>, with its GATEWAY_TOKEN added
//   /browser/           optional (ADMIN_BROWSER=1): a browser of this server in the page, see browser-view.js
// The instances themselves keep listening on localhost only.
import fs from 'fs';
import path from 'path';
import http from 'http';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { createBrowserView } from './browser-view.js';

const CODE_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(CODE_DIR, '..');
const DATA = path.join(ROOT, 'data');
const DIR = path.resolve(process.env.WA_DATA || path.join(DATA, 'admin'));
fs.mkdirSync(DIR, { recursive: true });
try { process.loadEnvFile(path.join(DIR, '.env')); } catch { /* optional */ }
const env = (k, d) => (process.env[k] ?? '') === '' ? d : process.env[k];

const CFG = {
  host: env('ADMIN_HOST', '127.0.0.1'),
  port: Number(env('ADMIN_PORT', 3900)),
  hash: env('ADMIN_PASSWORD_HASH', ''),             // scrypt$<salt hex>$<hash hex>
  days: Number(env('ADMIN_SESSION_DAYS', 7)),
  trustProxy: env('ADMIN_TRUST_PROXY', '1') === '1', // client IP from CF-Connecting-IP / X-Forwarded-For
};
const readEnv = f => { try { return Object.fromEntries(fs.readFileSync(f, 'utf8').split('\n').map(l => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/)).filter(Boolean).map(m => [m[1], m[2].replace(/^["']|["']$/g, '')])); } catch { return null; } };
const LANG = (env('ASSISTANT_LANG', '') || readEnv(path.join(DATA, 'dispatch', '.env'))?.ASSISTANT_LANG || 'en') === 'id' ? 'id' : 'en';

// Instances = folders in data/ with a .env (except admin). Read on every request: no restart needed.
function instances() {
  const out = {};
  for (const name of (fs.existsSync(DATA) ? fs.readdirSync(DATA) : []).sort()) {
    if (name === 'admin' || name === 'browser' || !/^[\w-]+$/.test(name)) continue;
    const e = readEnv(path.join(DATA, name, '.env'));
    if (!e) continue;
    out[name] = { port: Number(e.PORT || (name === 'dispatch' ? 3921 : 3917)), token: e.GATEWAY_TOKEN || '' };
  }
  return out;
}

// Session cookie = <expiry>.<hmac>. The key depends on the password hash, so changing the password logs everyone out.
const SECRET_FILE = path.join(DIR, 'secret');
if (!fs.existsSync(SECRET_FILE)) fs.writeFileSync(SECRET_FILE, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
const key = () => crypto.createHash('sha256').update(fs.readFileSync(SECRET_FILE, 'utf8') + CFG.hash).digest();
const sign = exp => crypto.createHmac('sha256', key()).update(String(exp)).digest('hex');
const COOKIE = 'wa_admin';
function loggedIn(req) {
  const c = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE + '='));
  if (!c || !CFG.hash) return false;
  const [exp, mac] = c.slice(COOKIE.length + 1).split('.');
  if (!exp || !mac || Number(exp) < Date.now()) return false;
  const a = Buffer.from(mac), b = Buffer.from(sign(exp));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function checkPassword(pw) {
  const [algo, salt, hex] = CFG.hash.split('$');
  if (algo !== 'scrypt' || !salt || !hex) return false;
  const got = crypto.scryptSync(String(pw), Buffer.from(salt, 'hex'), 64);
  const want = Buffer.from(hex, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

// Same format as `wizard.mjs admin-password`. Applies at once: the hash in memory changes too, so every old cookie is void.
function savePassword(pw) {
  const salt = crypto.randomBytes(16), hash = `scrypt$${salt.toString('hex')}$${crypto.scryptSync(pw, salt, 64).toString('hex')}`;
  const f = path.join(DIR, '.env'), line = `ADMIN_PASSWORD_HASH=${hash}`, re = /^ADMIN_PASSWORD_HASH=.*$/m;
  const txt = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  fs.writeFileSync(f + '.tmp', re.test(txt) ? txt.replace(re, () => line) : txt + (txt && !txt.endsWith('\n') ? '\n' : '') + line + '\n', { mode: 0o600 });
  fs.renameSync(f + '.tmp', f);
  CFG.hash = hash;
}

// Brute force: 5 wrong per IP = locked 15 min; 20 wrong in total within 15 min = everyone locked 15 min.
const LOCK_MS = 15 * 60000, fails = {}; let globalFails = [];
const clientIp = req => (CFG.trustProxy && (req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim())) || req.socket.remoteAddress || '?';
function locked(ip) {
  const now = Date.now();
  globalFails = globalFails.filter(t => now - t < LOCK_MS);
  const f = fails[ip];
  return globalFails.length >= 20 || (f && f.n >= 5 && now - f.at < LOCK_MS);
}
function noteFail(ip) {
  const now = Date.now(), f = fails[ip] && now - fails[ip].at < LOCK_MS ? fails[ip] : { n: 0 };
  fails[ip] = { n: f.n + 1, at: now }; globalFails.push(now);
}

const TXT = {
  en: { title: 'WA assistant admin', password: 'Password', login: 'Log in', logout: 'Log out', wrong: 'Wrong password.',
        locked: 'Too many wrong attempts. Try again in 15 minutes.', notSet: 'No admin password yet. On the server run: node scripts/wizard.mjs admin-password',
        none: 'No instances found in data/.', open: 'Open',
        change: 'Change password', oldPw: 'Current password', newPw: 'New password (min. 12 characters)', again: 'New password again', save: 'Save', back: 'Back',
        short: 'Too short: use at least 12 characters.', differ: 'The two new passwords are different.', same: 'That is the current password.', changed: 'Password changed. Other devices are logged out.',
        waChanged: 'The web admin password was just changed. Was it not you? On the server run: node scripts/wizard.mjs admin-password, then pm2 restart wa-admin' },
  id: { title: 'Admin asisten WA', password: 'Sandi', login: 'Masuk', logout: 'Keluar', wrong: 'Sandi salah.',
        locked: 'Terlalu banyak salah sandi. Coba lagi 15 menit lagi.', notSet: 'Sandi admin belum diatur. Di server jalankan: node scripts/wizard.mjs admin-password',
        none: 'Belum ada instance di data/.', open: 'Buka',
        change: 'Ganti sandi', oldPw: 'Sandi sekarang', newPw: 'Sandi baru (min. 12 karakter)', again: 'Ulangi sandi baru', save: 'Simpan', back: 'Kembali',
        short: 'Terlalu pendek: minimal 12 karakter.', differ: 'Dua sandi barunya tidak sama.', same: 'Itu sandi yang sekarang.', changed: 'Sandi sudah diganti. Perangkat lain otomatis keluar.',
        waChanged: 'Sandi admin web barusan diganti. Bukan kamu? Di server jalankan: node scripts/wizard.mjs admin-password, lalu pm2 restart wa-admin' },
}[LANG];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const page = body => `<!DOCTYPE html><html lang="${LANG}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${TXT.title}</title>
<style>body{font-family:system-ui,sans-serif;background:#f4f5f7;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center}
.card{background:#fff;border-radius:12px;box-shadow:0 2px 12px #0001;padding:28px;width:min(360px,90vw)}h1{font-size:20px;margin:0 0 18px}
a.muted{display:inline-block;margin-top:14px}input,button,a.btn{box-sizing:border-box;width:100%;font-size:16px;padding:11px;border-radius:8px;border:1px solid #ccd}button,a.btn{background:#128c7e;color:#fff;border:0;margin-top:12px;cursor:pointer;display:block;text-align:center;text-decoration:none}
.err{color:#b00020;margin-top:10px}.muted{color:#667;font-size:14px}form.out button{background:#eee;color:#333}</style></head><body><div class="card"><h1>${TXT.title}</h1>${body}</div></body></html>`;
const SEC = { 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'cache-control': 'no-store' };
const html = (res, code, body, extra = {}) => { res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', ...SEC, ...extra }); res.end(page(body)); };
const loginForm = msg => `<form method="post" action="/login"><input type="password" name="password" placeholder="${TXT.password}" autofocus autocomplete="current-password" required><button>${TXT.login}</button>${msg ? `<div class="err">${esc(msg)}</div>` : ''}</form>`;
const pwForm = (msg, ok) => `<form method="post" action="/password"><input type="text" name="u" value="admin" autocomplete="username" hidden>${[['old', TXT.oldPw, 'current-password'], ['new', TXT.newPw, 'new-password'], ['again', TXT.again, 'new-password']]
  .map(([n, l, a]) => `<input type="password" name="${n}" placeholder="${l}" autocomplete="${a}"${n === 'old' ? '' : ' minlength="12" style="margin-top:10px"'} required>`).join('')}<button>${TXT.save}</button>${msg ? `<div class="${ok ? 'muted' : 'err'}">${esc(msg)}</div>` : ''}</form><p><a class="muted" href="/">${TXT.back}</a></p>`;
const secure = req => req.headers['x-forwarded-proto'] === 'https' || !!req.headers['cf-connecting-ip'];

// POST from another site: refused (the cookie is SameSite=Strict as well)
// Browsers send "Origin: null" under some referrer policies, so Sec-Fetch-Site decides when it is there.
function sameOrigin(req) {
  const sfs = req.headers['sec-fetch-site'];
  if (sfs) return sfs === 'same-origin' || sfs === 'none';
  const o = req.headers.origin;
  if (!o) return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}
const readBody = (req, max = 4096) => new Promise((ok, no) => { let b = ''; req.on('data', d => { b += d; if (b.length > max) { no(new Error('too large')); req.destroy(); } }); req.on('end', () => ok(b)); });

const newCookie = req => { const exp = Date.now() + CFG.days * 86400000; return `${COOKIE}=${exp}.${sign(exp)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${CFG.days * 86400}${secure(req) ? '; Secure' : ''}`; };
const sessionId = req => (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE + '=')) || '';
const browser = createBrowserView({ root: ROOT, env, lang: LANG, html, esc, readBody, sessionId, log: m => console.log(`[${new Date().toISOString()}] ${m}`) });

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (p === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
    if (p === '/login' && req.method === 'POST') {
      const ip = clientIp(req);
      if (!sameOrigin(req)) return html(res, 403, loginForm('Forbidden'));
      if (!CFG.hash) return html(res, 503, `<p class="err">${esc(TXT.notSet)}</p>`);
      if (locked(ip)) return html(res, 429, loginForm(TXT.locked));
      const pw = new URLSearchParams(await readBody(req)).get('password') || '';
      if (!checkPassword(pw)) { noteFail(ip); console.log(`[${new Date().toISOString()}] wrong password from ${ip}`); return html(res, 401, loginForm(locked(ip) ? TXT.locked : TXT.wrong)); }
      delete fails[ip];
      res.writeHead(303, { location: '/', ...SEC, 'set-cookie': newCookie(req) });
      return res.end();
    }
    if (p === '/logout' && req.method === 'POST') {
      res.writeHead(303, { location: '/login', ...SEC, 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0` });
      return res.end();
    }
    if (!loggedIn(req)) {
      if (p.includes('/api/')) { res.writeHead(401, { 'content-type': 'application/json', ...SEC }); return res.end('{"error":"login required"}'); }
      return html(res, CFG.hash ? 200 : 503, CFG.hash ? loginForm('') : `<p class="err">${esc(TXT.notSet)}</p>`);
    }
    if (!sameOrigin(req)) { res.writeHead(403, SEC); return res.end('forbidden'); }

    if (p === '/password') {
      if (req.method !== 'POST') return html(res, 200, pwForm());
      const ip = clientIp(req), q = new URLSearchParams(await readBody(req)), pw = q.get('new') || '';
      if (locked(ip)) return html(res, 429, pwForm(TXT.locked));
      if (!checkPassword(q.get('old') || '')) { noteFail(ip); console.log(`[${new Date().toISOString()}] change password: wrong current password from ${ip}`); return html(res, 401, pwForm(locked(ip) ? TXT.locked : TXT.wrong)); }
      const bad = pw.length < 12 ? TXT.short : pw !== q.get('again') ? TXT.differ : checkPassword(pw) ? TXT.same : '';
      if (bad) return html(res, 400, pwForm(bad));
      savePassword(pw); delete fails[ip];
      console.log(`[${new Date().toISOString()}] password changed from ${ip}`);
      browser.notify(TXT.waChanged).then(ok => { if (!ok) console.log('password notice could not be sent'); });
      return html(res, 200, `<p class="muted">${esc(TXT.changed)}</p><a class="btn" href="/">${TXT.back}</a>`, { 'set-cookie': newCookie(req) });
    }

    const list = instances();
    if (p === '/' || p === '/login') {
      const names = Object.keys(list);
      let links = names.length ? names.map(n => `<a class="btn" href="/${n}/">${TXT.open} ${esc(n)}</a>`).join('') : `<p class="muted">${TXT.none}</p>`;
      if (browser.on) links += `<a class="btn" href="/browser/">${TXT.open} ${browser.title.toLowerCase()}</a>`;
      return html(res, 200, `${links}<p style="text-align:center"><a class="muted" href="/password">${TXT.change}</a></p><form class="out" method="post" action="/logout"><button>${TXT.logout}</button></form>`);
    }
    if (browser.on && (p === '/browser' || p.startsWith('/browser/'))) return await browser.handle(req, res, p, secure(req));
    const m = p.match(/^\/([\w-]+)(\/.*)?$/);
    const inst = m && list[m[1]];
    if (!inst) { res.writeHead(404, SEC); return res.end('not found'); }
    if (!m[2]) { res.writeHead(301, { location: `/${m[1]}/` }); return res.end(); }

    const headers = { ...req.headers, host: `127.0.0.1:${inst.port}` };
    delete headers.cookie; delete headers.authorization;
    if (inst.token) headers.authorization = `Bearer ${inst.token}`;
    const up = http.request({ host: '127.0.0.1', port: inst.port, method: req.method, path: m[2] + url.search, headers }, r => {
      res.writeHead(r.statusCode, { ...r.headers, 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin' });
      r.pipe(res);
    });
    up.on('error', e => { if (!res.headersSent) { res.writeHead(502, { 'content-type': 'text/plain' }); } res.end(`${m[1]} is not answering (${e.code || e.message})`); });
    req.pipe(up);
  } catch (e) {
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('error');
    console.log('error:', e.message);
  }
});
// WebSocket: only the browser view uses it. Browsers always send Origin here, so it is required.
server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => {});
  let same = false; try { same = new URL(req.headers.origin).host === req.headers.host; } catch { /* no origin */ }
  browser.upgrade(req, socket, head, same && loggedIn(req));
});
server.listen(CFG.port, CFG.host, () => console.log(`admin on http://${CFG.host}:${CFG.port} (${CFG.hash ? 'password set' : 'NO PASSWORD SET'}; instances: ${Object.keys(instances()).join(', ') || '-'})`));
