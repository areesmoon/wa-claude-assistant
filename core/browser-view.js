// Optional part of the web admin (ADMIN_BROWSER=1, Linux only): /browser/ shows a Chromium of this server in the page (noVNC),
// so the owner can log in to a website by hand. The login stays in the profile that Claude's Playwright MCP uses.
// Two locks: the admin password (admin.js) and a one-time code sent to the owner's WhatsApp by the assistant number.
// Nothing runs until a code is accepted; everything is stopped by "Done", after some idle minutes, or after the hard limit.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';

const TXT = {
  en: { title: 'Browser', intro: 'Log in to a website in the browser of this server. Claude can then use that login, without ever knowing your password.',
        url: 'Website address', send: 'Send code to WhatsApp', sent: 'A 6-digit code is on its way to your WhatsApp. It is valid for 5 minutes.', code: 'Code', start: 'Open browser',
        running: 'The browser is already open. To see it here, ask for a code.', back: 'Back', done: 'Done', doneNote: 'Logged in? Press Done so the login is saved.',
        badUrl: 'Type a full address that starts with http:// or https://', badCode: 'Wrong or expired code.', wait: 'Too many codes. Try again in 10 minutes.',
        busy: 'A Claude session is using the browser right now. Try again in a few minutes.', fail: 'The browser could not be started: ', missing: 'Not available on this server, missing: ',
        sendFail: 'The code could not be sent over WhatsApp. Check that wa-dispatch is connected.',
        wa: (c, h) => `Browser code: ${c}\nValid for 5 minutes, one use (${h}). Did not ask for it? Someone knows your admin password: change it.` },
  id: { title: 'Browser', intro: 'Login ke sebuah situs lewat browser di server ini. Setelah itu Claude bisa memakai login-nya tanpa pernah tahu sandimu.',
        url: 'Alamat situs', send: 'Kirim kode ke WhatsApp', sent: 'Kode 6 angka sedang dikirim ke WhatsApp-mu. Berlaku 5 menit.', code: 'Kode', start: 'Buka browser',
        running: 'Browsernya sudah terbuka. Untuk melihatnya di sini, minta kode dulu.', back: 'Kembali', done: 'Selesai', doneNote: 'Sudah login? Tekan Selesai supaya login-nya tersimpan.',
        badUrl: 'Tulis alamat lengkap yang diawali http:// atau https://', badCode: 'Kode salah atau sudah kedaluwarsa.', wait: 'Terlalu banyak minta kode. Coba lagi 10 menit lagi.',
        busy: 'Ada sesi Claude yang sedang memakai browser. Coba lagi beberapa menit lagi.', fail: 'Browser gagal dibuka: ', missing: 'Tidak bisa dipakai di server ini, belum ada: ',
        sendFail: 'Kode gagal dikirim lewat WhatsApp. Cek apakah wa-dispatch tersambung.',
        wa: (c, h) => `Kode browser: ${c}\nBerlaku 5 menit, sekali pakai (${h}). Bukan kamu yang minta? Berarti ada yang tahu sandi adminmu: segera ganti.` },
};
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.ttf': 'font/ttf', '.oga': 'audio/ogg', '.mp3': 'audio/mpeg' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const which = names => { for (const n of names) for (const d of (process.env.PATH || '').split(':')) { const f = path.join(d, n); try { fs.accessSync(f, fs.constants.X_OK); return f; } catch { /* next */ } } return ''; };

/** pid of a real Chromium that has this profile open (the Playwright MCP server itself only mentions the path: not a browser). */
export function profileUser(profile) {
  for (const p of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(p)) continue;
    try {
      if (!/chrom/i.test(path.basename(fs.readlinkSync(`/proc/${p}/exe`)))) continue;
      const args = fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').split(/[\0 ]/);
      if (args.some((a, i) => a === `--user-data-dir=${profile}` || (a === '--user-data-dir' && args[i + 1] === profile))) return Number(p);
    } catch { /* process gone */ }
  }
  return 0;
}

export function createBrowserView({ root, env, lang, html, esc, readBody, sessionId, log }) {
  const T = TXT[lang] || TXT.en;
  const CFG = {
    on: env('ADMIN_BROWSER', '0') === '1' && process.platform === 'linux',
    profile: path.resolve(env('BROWSER_PROFILE', path.join(os.homedir(), '.browser-profile'))),
    novnc: env('NOVNC_DIR', '/usr/share/novnc'),
    idleMs: Number(env('BROWSER_IDLE_MIN', 15)) * 60000,
    maxMs: Number(env('BROWSER_MAX_MIN', 60)) * 60000,
    project: env('BROWSER_CODE_PROJECT', 'claude'), // its contacts in wa-dispatch receive the code
  };
  let run = null;            // { procs, port, started, lastInput, grants:Set, sockets:Set }
  let starting = false;
  const codes = new Map();   // session -> { hash, url, until, tries }
  let asked = [];            // times of the last requested codes
  const sha = s => crypto.createHash('sha256').update(s).digest();
  const cookie = req => (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('wa_browser='))?.slice(11) || '';
  const granted = req => !!(run && cookie(req) && run.grants.has(`${sessionId(req)}|${cookie(req)}`));
  const tools = () => ({ chromium: which(['chromium-browser', 'chromium', 'google-chrome']), Xvfb: which(['Xvfb']), x11vnc: which(['x11vnc']), websockify: which(['websockify']),
    novnc: fs.existsSync(path.join(CFG.novnc, 'vnc.html')) ? CFG.novnc : '' });

  function sendCode(text) {
    return new Promise(ok => {
      const c = execFile(process.execPath, [path.join(root, 'dispatch', 'gw.js'), 'send', CFG.project, '--stdin'], { timeout: 60000, windowsHide: true }, e => ok(!e));
      c.stdin.on('error', () => {}); c.stdin.end(text);
    });
  }

  const freePort = () => new Promise((ok, no) => { const s = net.createServer(); s.on('error', no); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
  const portOpen = port => new Promise(ok => { const s = net.connect(port, '127.0.0.1', () => { s.destroy(); ok(true); }); s.on('error', () => ok(false)); });
  async function until(fn, ms, what) { for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await fn()) return; throw new Error(what); }

  // Screen of the remote browser = shape of the device that asked (Chromium needs at least ~500 px width)
  function screenSize(v) {
    const m = /^(\d{2,5})x(\d{2,5})$/.exec(v || ''); if (!m) return [1366, 900];
    const w = Math.min(1600, Math.max(520, Number(m[1])));
    return [w, Math.round(Math.min(1100, Math.max(600, w * Number(m[2]) / Number(m[1]))))];
  }
  async function start(url, [w, h]) {
    const t = tools();
    if (profileUser(CFG.profile)) throw Object.assign(new Error('busy'), { busy: true });
    fs.mkdirSync(CFG.profile, { recursive: true, mode: 0o700 });
    let disp = 90; while (fs.existsSync(`/tmp/.X11-unix/X${disp}`) || fs.existsSync(`/tmp/.X${disp}-lock`)) disp++;
    // Only what a browser needs: no tokens or hashes of this app
    const e = { HOME: os.homedir(), PATH: process.env.PATH, LANG: process.env.LANG || 'C.UTF-8', DISPLAY: `:${disp}` };
    const me = { procs: [], port: 0, started: Date.now(), lastInput: Date.now(), grants: new Set(), sockets: new Set(), timer: null };
    const go = (name, cmd, args) => {
      const p = spawn(cmd, args, { env: e, stdio: 'ignore' });
      p.on('error', err => log(`browser: ${name}: ${err.message}`));
      p.on('exit', () => { p.gone = true; if (run === me) stop(`${name} closed`); }); // closing the Chromium window also ends it
      me.procs.unshift(p); return p;                                                  // stop order: Chromium first, X last
    };
    try {
      const x = go('Xvfb', t.Xvfb, [`:${disp}`, '-screen', '0', `${w}x${h}x24`, '-nolisten', 'tcp']);
      await until(() => !x.gone && fs.existsSync(`/tmp/.X11-unix/X${disp}`), 8000, 'Xvfb');
      const vnc = await freePort();
      // x11vnc walks through every possible file number on each connection: with a huge limit (1e9 on some servers) it hangs
      go('x11vnc', '/bin/sh', ['-c', 'ulimit -n 1024; exec "$0" "$@"', t.x11vnc, '-display', `:${disp}`, '-localhost', '-rfbport', String(vnc), '-forever', '-shared', '-nopw', '-quiet', '-noxdamage']);
      await until(() => portOpen(vnc), 10000, 'x11vnc');
      me.port = await freePort();
      go('websockify', t.websockify, ['--heartbeat', '30', `127.0.0.1:${me.port}`, `127.0.0.1:${vnc}`]);
      await until(() => portOpen(me.port), 10000, 'websockify');
      const c = go('chromium', t.chromium, [`--user-data-dir=${CFG.profile}`, '--no-first-run', '--no-default-browser-check', ...(process.getuid() === 0 ? ['--no-sandbox', '--test-type'] : []),
        '--window-position=0,0', `--window-size=${w},${h}`, url]);
      await sleep(1500);
      if (c.gone) throw new Error('chromium');
    } catch (err) { await kill(me); throw err; }
    me.timer = setInterval(() => {
      const now = Date.now();
      if (now - me.lastInput > CFG.idleMs) stop('idle'); else if (now - me.started > CFG.maxMs) stop('time limit');
    }, 5000);
    run = me;
    log(`browser: opened ${new URL(url).host}`);
  }
  async function kill(r) {
    clearInterval(r.timer);
    for (const s of r.sockets) s.destroy();
    for (const p of r.procs) { // one by one: Chromium gets time to write the login to its profile
      if (p.gone || !p.pid) continue;
      p.kill('SIGTERM');
      for (let i = 0; i < 80 && !p.gone; i++) await sleep(100);
      if (!p.gone) p.kill('SIGKILL');
    }
  }
  let stopping = null;
  function stop(why) {
    if (!run) return stopping || Promise.resolve();
    const r = run; run = null;
    log(`browser: closed (${why})`);
    return (stopping = kill(r).finally(() => { stopping = null; }));
  }

  const form = (action, inner, msg) => `<form method="post" action="${action}">${inner}${msg ? `<div class="err">${esc(msg)}</div>` : ''}</form>`;
  const back = `<p><a class="muted" href="/">${T.back}</a></p>`;
  const askPage = (res, code = 200, msg = '', url = '') => html(res, code, `<p class="muted">${run ? T.running : T.intro}</p>` + form('/browser/code',
    `${run ? '' : `<input type="text" inputmode="url" name="url" placeholder="${T.url}" value="${esc(url || 'https://')}" autocapitalize="off" autocomplete="off" required><input type="hidden" name="screen" id="s"><script>s.value=innerWidth+'x'+Math.max(200,innerHeight-52)</script>`}<button>${T.send}</button>`, msg) + back);
  const codePage = (res, code = 200, msg = '') => html(res, code, `<p class="muted">${T.sent}</p>` + form('/browser/start',
    `<input type="text" inputmode="numeric" name="code" maxlength="6" placeholder="${T.code}" autocomplete="one-time-code" autofocus required><button>${T.start}</button>`, msg) + `<p><a class="muted" href="/browser/">${T.back}</a></p>`);
  const viewPage = res => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY', 'cache-control': 'no-store', 'referrer-policy': 'same-origin' });
    res.end(`<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${T.title}</title>
<style>html,body{margin:0;height:100%;font-family:system-ui,sans-serif;background:#222}body{display:flex;flex-direction:column;height:100dvh}
form{display:flex;gap:12px;align-items:center;justify-content:space-between;padding:8px 12px;background:#fff;margin:0;font-size:14px;color:#445}
button{background:#128c7e;color:#fff;border:0;border-radius:8px;padding:9px 18px;font-size:15px;cursor:pointer}iframe{flex:1;border:0;width:100%}</style></head><body>
<form method="post" action="/browser/stop"><span>${T.doneNote}</span><button>${T.done}</button></form>
<iframe id="v" src="/browser/novnc/vnc.html?autoconnect=true&amp;reconnect=true&amp;resize=scale&amp;path=browser/ws" allow="clipboard-read; clipboard-write"></iframe>
<script>let used=true;const f=document.getElementById('v');
f.addEventListener('load',()=>{for(const e of ['pointerdown','pointermove','keydown','touchstart','wheel','input'])f.contentWindow.addEventListener(e,()=>{used=true},{capture:true,passive:true})});
setInterval(async()=>{const u=used;used=false;try{const r=await fetch('/browser/ping'+(u?'?used=1':''),{method:'POST'});if(r.status===410||r.status===401)location.href='/browser/'}catch{used=used||u}},10000)</script></body></html>`);
  };
  const redirect = (res, to, extra = {}) => { res.writeHead(303, { location: to, 'cache-control': 'no-store', ...extra }); res.end(); };

  /** Called by admin.js after the password and same-origin checks. */
  async function handle(req, res, p, secure) {
    const missing = Object.entries(tools()).filter(([, v]) => !v).map(([k]) => k);
    if (missing.length) return html(res, 503, `<p class="err">${esc(T.missing + missing.join(', '))}</p>${back}`);
    const sid = sessionId(req), post = req.method === 'POST';
    if (p === '/browser') return redirect(res, '/browser/');
    if (p === '/browser/' && !post) return granted(req) ? viewPage(res) : askPage(res);

    if (p === '/browser/code' && post) {
      let url = '', size = null;
      if (!run) {
        const q = new URLSearchParams(await readBody(req)); size = screenSize(q.get('screen'));
        try { const u = new URL(String(q.get('url') || '').trim()); if (/^https?:$/.test(u.protocol) && u.hostname) url = u.href; } catch { /* not an address */ }
        if (!url) return askPage(res, 400, T.badUrl);
        if (profileUser(CFG.profile)) return askPage(res, 409, T.busy, url);
      }
      const now = Date.now(); asked = asked.filter(t => now - t < 600000);
      if (asked.length >= 4) return askPage(res, 429, T.wait, url);
      asked.push(now);
      const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
      const entry = { hash: sha(code), url, size, until: now + 300000, tries: 0 };
      codes.set(sid, entry);
      log('browser: code requested');
      sendCode(T.wa(code, url ? new URL(url).host : T.title)).then(ok => { if (!ok) { entry.failed = true; log('browser: code could not be sent'); } });
      return codePage(res);
    }
    if (p === '/browser/start' && post) {
      const given = String(new URLSearchParams(await readBody(req)).get('code') || '').replace(/\D/g, '');
      const c = codes.get(sid);
      if (c?.failed) { codes.delete(sid); return askPage(res, 502, T.sendFail, c.url); }
      if (!c || c.until < Date.now() || ++c.tries > 5) { codes.delete(sid); return askPage(res, 401, T.badCode, c?.url); }
      if (!crypto.timingSafeEqual(c.hash, sha(given))) { log('browser: wrong code'); return codePage(res, 401, T.badCode); }
      codes.delete(sid);
      if (!run) {
        if (starting || !c.url) return askPage(res, 409, T.busy, c.url);
        starting = true;
        try { await stopping; await start(c.url, c.size); }
        catch (e) { log(`browser: start failed: ${e.message}`); return askPage(res, e.busy ? 409 : 500, e.busy ? T.busy : T.fail + e.message, c.url); }
        finally { starting = false; }
      }
      const token = crypto.randomBytes(24).toString('hex');
      run?.grants.add(`${sid}|${token}`);
      return redirect(res, '/browser/', { 'set-cookie': `wa_browser=${token}; Path=/browser; HttpOnly; SameSite=Strict; Max-Age=${Math.round(CFG.maxMs / 1000)}${secure ? '; Secure' : ''}` });
    }

    // Everything below: only the browser that entered the code
    if (!granted(req)) { if (p === '/browser/ping') { res.writeHead(410); return res.end(); } return redirect(res, '/browser/'); }
    if (p === '/browser/ping' && post) { if (/[?&]used=1/.test(req.url)) run.lastInput = Date.now(); res.writeHead(204); return res.end(); }
    if (p === '/browser/stop' && post) { await stop('done'); return redirect(res, '/browser/'); }
    if (p.startsWith('/browser/novnc/') && !post) {
      const base = fs.realpathSync(CFG.novnc);
      let f = ''; try { f = fs.realpathSync(path.join(base, decodeURIComponent(p.slice(15)))); } catch { /* not there */ }
      if (!f.startsWith(base + path.sep) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'x-frame-options': 'SAMEORIGIN', 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=3600' });
      return fs.createReadStream(f).pipe(res);
    }
    res.writeHead(404); res.end('not found');
  }

  /** WebSocket /browser/ws -> local websockify. `allowed` = password cookie + same origin, checked by admin.js. */
  function upgrade(req, socket, head, allowed) {
    if (!CFG.on || !allowed || new URL(req.url, 'http://x').pathname !== '/browser/ws' || !granted(req)) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    const r = run, up = net.connect(r.port, '127.0.0.1', () => {
      const keep = ['upgrade', 'connection', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions'].filter(k => req.headers[k]);
      up.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${r.port}\r\n${keep.map(k => `${k}: ${req.headers[k]}\r\n`).join('')}\r\n`);
      if (head.length) up.write(head);
      up.pipe(socket); socket.pipe(up);
    });
    socket.setTimeout(0); socket.setNoDelay(true); up.setNoDelay(true);
    for (const [a, b] of [[up, socket], [socket, up]]) { r.sockets.add(a); a.on('error', () => b.destroy()); a.on('close', () => { r.sockets.delete(a); b.destroy(); }); }
  }
  for (const s of ['SIGINT', 'SIGTERM']) if (CFG.on) process.once(s, () => { Promise.race([stop('admin restart'), sleep(1400)]).finally(() => process.exit(0)); });
  return { on: CFG.on, title: T.title, handle, upgrade, notify: sendCode };
}
