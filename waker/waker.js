#!/usr/bin/env node
// dispatch-waker — membangunkan sesi Claude project yang sedang tidak aktif (tanpa AI).
//
// Mengawasi logs/<project>.events. Ada perintah masuk untuk project P, lalu setelah WAKER_GRACE_SEC
// pesannya masih "belum dibaca" (tidak ada sesi yang menjalankan `gw.js read P`) -> berarti tidak ada
// sesi yang menunggu. Waker lalu:
//   1. lapor singkat "@P sesi lagi gak aktif, saya bangunkan",
//   2. memastikan ada tmux `P` berisi `claude` interaktif di PROJECTS_DIR/P (dibuat kalau belum ada),
//   3. mengetikkan perintah ke sesi itu (tmux send-keys): baca pesan, kerjakan, lapor, jalankan penunggu.
// Sesi tmux (nama = nama folder) tetap hidup; lihat dengan `tmux attach -t P`. Cek sesi cukup `tmux ls`: ada = perintah
// diketikkan ke sesi itu, tidak ada = dibuat baru. Waker tidak pernah mematikan sesi.
// Batas: WAKER_MAX_PER_DAY bangun per project per hari. Log: logs/waker.log.
// @claude (26 Des): project khusus urusan server, foldernya server/ di repo ini (bukan /root/claude). Sesinya ditutup
// otomatis kalau diam WAKER_IDLE_CLOSE menit (default claude:30), jadi cuma hidup saat dibangunkan.
// Dialog izin Claude ("Do you want to proceed?") di sesi tmux mana pun dikirim ke chat + screenshot; balas "@project 1/2/3"
// untuk memilih. Selama dialog terbuka, waker tidak mengetik apa pun ke sesi itu (Enter bisa memilih opsi tanpa sengaja).
// Remote Control: sesi baru TIDAK otomatis /remote-control (kecuali WAKER_AUTO_RC=1). Perintah chat "rc on" / "rc off"
// (juga "remote on/off", "aktifkan/matikan remote control") ditangani waker sendiri: mengetik /remote-control ke
// tmux project (off = pilih "Disconnect this session"), lalu lapor hasil + link. Sesi Claude cukup mengabaikannya.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { parseEnv } from 'util';
import { fileURLToPath } from 'url';
import { projectList } from '../core/projects.js';
import { t, stamp, when } from '../core/i18n.js';
import { run, hideFromSessions, tmux as tmuxRun, pythonBin, claudeCmd, quotePath, processArgs, parseProjectDirs, realDir } from '../core/platform.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));            // kode waker (pane-shot.py)
const DATA = path.resolve(process.env.WA_DATA || path.join(DIR, '..', 'data', 'dispatch')); // data instance dispatch
const GW = path.join(DIR, '..', 'dispatch', 'gw.js');
try { process.loadEnvFile(path.join(DATA, '.env')); } catch { /* opsional */ }
const env = (k, d) => (process.env[k] ?? '') === '' ? d : process.env[k];
const CFG = {
  base: `http://127.0.0.1:${env('PORT', '3921')}`,
  token: env('GATEWAY_TOKEN', ''),
  graceMs: Number(env('WAKER_GRACE_SEC', '15')) * 1000,
  cooldownMs: Number(env('WAKER_COOLDOWN_MIN', '10')) * 60000,  // setelah membangunkan, tunggu segini sebelum bangun ulang
  maxPerDay: Number(env('WAKER_MAX_PER_DAY', '20')),
  permissionMode: env('WAKER_PERMISSION_MODE', 'default'),
  root: env('PROJECTS_DIR', env('WAKER_PROJECT_ROOT', env('DISPATCH_PROJECTS_DIR', os.homedir()))),
  autoRc: env('WAKER_AUTO_RC', '0') === '1',
  serverProject: env('SERVER_PROJECT', 'claude').toLowerCase(),        // kosongkan = @claude mati
  serverAll: env('SERVER_ALL_PROJECTS', '0') === '1',                  // @claude bekerja di PROJECTS_DIR (semua project)
  serverPermissionMode: env('SERVER_PERMISSION_MODE', ''),             // kosong = sama dengan WAKER_PERMISSION_MODE
  relayPermission: env('WAKER_RELAY_PERMISSION', '1') === '1',
};
// project:menit, mis. "claude:30,project-a:120" -> sesi ditutup otomatis setelah diam sekian menit
const idleClose = Object.fromEntries(env('WAKER_IDLE_CLOSE', CFG.serverProject ? `${CFG.serverProject}:30` : '').split(',')
  .map(x => x.split(':').map(y => y.trim())).filter(([k, v]) => k && Number(v) > 0).map(([k, v]) => [k.toLowerCase(), Number(v) * 60000]));
// project:folder kalau foldernya bukan /root/<project>. @claude default = server/ di repo ini.
const projectDirs = parseProjectDirs(env('WAKER_PROJECT_DIRS', ''));
// SERVER_ALL_PROJECTS=1: foldernya PROJECTS_DIR, aturannya (server/CLAUDE.md) dimuat lewat --append-system-prompt-file. Jangan taruh
// CLAUDE.md di PROJECTS_DIR: file di folder induk ikut terbaca oleh sesi semua project di bawahnya.
const SERVER_RULES = path.resolve(DIR, '..', 'server', 'CLAUDE.md');
if (CFG.serverProject && !projectDirs[CFG.serverProject]) projectDirs[CFG.serverProject] = CFG.serverAll ? CFG.root : path.dirname(SERVER_RULES);
const projectDir = p => realDir(projectDirs[p] || path.join(CFG.root, p));
// project = DISPATCH_PROJECTS + repo git di DISPATCH_PROJECTS_DIR (default /root); repo baru dikenal tanpa restart
const projects = projectList([...env('DISPATCH_PROJECTS', '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean), ...(CFG.serverProject ? [CFG.serverProject] : [])], CFG.root);
Object.defineProperty(CFG, 'projects', { get: projects, enumerable: true });

const LOGS = path.join(DATA, 'logs');
fs.mkdirSync(LOGS, { recursive: true });
const STATE_FILE = path.join(LOGS, 'waker-state.json');
const log = (...a) => { const l = `[${stamp()}] ${a.join(' ')}`; console.log(l); fs.appendFileSync(path.join(LOGS, 'waker.log'), l + '\n'); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

let state = {};
try { state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { /* baru */ }
const save = () => { fs.writeFileSync(STATE_FILE + '.tmp', JSON.stringify(state, null, 1)); fs.renameSync(STATE_FILE + '.tmp', STATE_FILE); };
const lines = f => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };

async function api(p, method = 'GET') {
  const r = await fetch(CFG.base + p, { method, headers: CFG.token ? { authorization: `Bearer ${CFG.token}` } : {} });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
// sess diisi = ikut kirim screenshot layar tmux sesi itu (untuk laporan kendala)
function report(project, text, sess) {
  let args = ['--stdin'];
  if (sess) {
    const img = path.join(LOGS, 'media', `pane-${project}.png`);
    try { fs.mkdirSync(path.dirname(img), { recursive: true }); } catch { /* */ }
    if (run(pythonBin(), [path.join(DIR, 'pane-shot.py'), sess, img], { timeout: 30000 }).status === 0) args = ['--image', img, text];
  }
  // langsung ke gw.js, bukan report.sh: di Windows `bash` bisa berarti WSL
  const r = run(process.execPath, [GW, 'send', project, '--raw', ...args], { input: text, env: { ...process.env, WA_DATA: DATA } });
  if (r.status !== 0) {
    log(`gagal lapor ${project}:`, r.stderr.trim());
    fs.appendFileSync(path.join(LOGS, 'report-failed.log'), `[${stamp()}] FAILED (rc=${r.status}) [${project}]: ${text}\n`);
  }
}
// Daftar sesi disimpan sebentar: satu panggilan tmux di Windows ~60-100 md, dan tick menanyakannya untuk tiap project.
let sessCache = { at: 0, list: [] };
const tmux = (...a) => { if (/^(new-session|kill-session|send-keys)$/.test(a[0])) sessCache.at = 0; return tmuxRun(...a); };
// Setelan dispatch (WA_DATA, isi .env) jangan diwarisi sesi Claude: server tmux yang lahir dari waker menyimpannya
// sebagai environment global, lalu perintah wa-gateway di semua sesi nyasar ke instance dispatch (30 Des 2026).
const PRIVATE_ENV = ['WA_DATA'];
try { PRIVATE_ENV.push(...Object.keys(parseEnv(fs.readFileSync(path.join(DATA, '.env'), 'utf8')))); } catch { /* opsional */ }
hideFromSessions(PRIVATE_ENV);
// Server tmux yang sudah telanjur menyimpan setelan itu dibersihkan (cuma yang nilainya sama persis dengan milik waker).
function cleanTmuxEnv() {
  const cur = new Set(tmux('show-environment', '-g').stdout.split(/\r?\n/));
  for (const k of PRIVATE_ENV) if (cur.has(`${k}=${process.env[k]}`)) tmux('set-environment', '-gu', k);
}
const today = () => stamp().slice(0, 10);

// Sesi project = sesi tmux bernama sama dengan folder. Ada di `tmux ls` = dianggap hidup (tidak pernah dimatikan).
const sessionExists = sess => {
  if (Date.now() - sessCache.at > 1000) sessCache = { list: tmux('list-sessions', '-F', '#{session_name}').stdout.split(/\r?\n/), at: Date.now() };
  return sessCache.list.includes(sess);
};
// Sesi yang dijalankan dengan perintah `claude remote-control` (server) tidak bisa diketik.
// Sesi `claude` biasa yang di dalamnya diketik /remote-control bisa: tetap muncul di claude.ai dan bisa diketik.
function isRemoteServer(sess) {
  const pid = tmux('display-message', '-p', '-t', `=${sess}:`, '#{pane_pid}').stdout.trim();
  return /claude\S* remote-control/.test(processArgs(pid));
}

// ---------- Remote Control lewat chat ----------
const RC_ON = /^(rc|remote(?:[ -]?control)?)\s+(on|nyala|nyalakan|aktif|aktifkan)$|^(aktifkan|nyalakan|hidupkan|enable|start)\s+(rc|remote(?:[ -]?control)?)$/i;
const RC_OFF = /^(rc|remote(?:[ -]?control)?)\s+(off|mati|matikan|nonaktif|nonaktifkan)$|^(matikan|nonaktifkan|putus(?:kan)?|disable|stop)\s+(rc|remote(?:[ -]?control)?)$/i;
// "tutup sesi" (+ "paksa" = tetap ditutup walau sesi sedang kerja). Ditangani waker, sesi Claude mengabaikannya.
// English: "close session" / "end session" / "session off" (+ "force").
const CLOSE = /^(tutup|matikan|akhiri|kill|stop|close|end)\s+(sesi|session)(\s+(paksa|force))?$|^(sesi|session)\s+(off|tutup|mati|close)(\s+(paksa|force))?$/i;
// "resume" / "resume session" / "lanjut sesi" (+ nomor dari daftar, atau "list"/"daftar"): buka lagi percakapan lama.
// "start session" / "new session" / "buka sesi" / "sesi baru": buka sesi baru (tanpa perintah). Ditangani waker.
const RESUME = /^(?:resume(?:\s+session)?|continue\s+session|lanjut(?:kan)?\s+sesi)(?:\s+(\d+|list|daftar|ls))?$/i;
const START = /^(?:(?:start|new|open|buka|mulai)\s+(?:sesi|session)(?:\s+(?:baru|new))?|sesi\s+baru)$/i;
const rcCommand = t => {
  t = t.trim().replace(/[.!?]+$/, '');
  if (RC_ON.test(t)) return 'on';
  if (RC_OFF.test(t)) return 'off';
  if (CLOSE.test(t)) return /\s(paksa|force)$/i.test(t) ? 'close-force' : 'close';
  const r = t.match(RESUME); if (r) return 'resume:' + (r[1] || '').toLowerCase();
  if (START.test(t)) return 'start';
  return null;
};
const pane = sess => tmux('capture-pane', '-p', '-t', `=${sess}:`).stdout || '';
const rcLink = sess => (pane(sess).match(/https:\/\/claude\.ai\/code\/session_\w+/g) || []).pop() || '';
const typeKeys = async (sess, text) => { tmux('send-keys', '-t', `=${sess}:`, '-l', text); await sleep(500); tmux('send-keys', '-t', `=${sess}:`, 'Enter'); };
// Tunggu sesi diam (tidak sedang mengerjakan sesuatu), supaya menu /remote-control langsung muncul
async function waitIdle(sess, ms = 120000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (!/esc to interrupt/i.test(pane(sess))) return true; await sleep(3000); }
  return false;
}

// Teks dialognya berubah antar versi Claude Code ("Trust this folder?" / "Trust this repository?"), jadi dicocokkan longgar.
// Versi 2.1.3xx: pertanyaannya jadi "Is this a project you created or one you trust?", pilihannya tetap "Yes, I trust this folder".
const TRUST_Q = /Trust this (folder|repository|directory|project|workspace)\?|^\s*(❯\s*)?(\d\.\s*)?Yes, I trust this (folder|repository|directory|project|workspace)\s*$/m;
const TRUST_YES = /❯\s*(\d\.\s*)?Yes, I trust this (folder|repository|directory|project|workspace)/;
async function acceptTrust(project, sess, dir) { // true = dipilih Yes, null = tidak ada dialog, false = gagal
  if (!TRUST_Q.test(tail(sess))) return null;
  for (let i = 0; i < 4; i++) {
    if (TRUST_YES.test(tail(sess))) {
      tmux('send-keys', '-t', `=${sess}:`, 'Enter'); await sleep(10000);
      const ok = sessionExists(sess) && !TRUST_Q.test(tail(sess));
      log(`${project}: trust folder ${dir} ${ok ? 'dipilih Yes otomatis' : 'gagal'}`);
      report(project, ok ? t('trustOk', { dir }) : t('trustNotReady', { dir, sess }), sessionExists(sess) ? sess : undefined);
      return ok;
    }
    tmux('send-keys', '-t', `=${sess}:`, 'Down'); await sleep(400);
  }
  log(`${project}: dialog trust folder tidak bisa dipilih`);
  report(project, t('trustFail', { p: project, sess }), sess);
  return false;
}
async function startSession(project, sess, dir, resumeId) {
  const isServer = project === CFG.serverProject;
  // resumeId = id percakapan lama (claude --resume), kosong = sesi baru
  cleanTmuxEnv();
  const r = tmux('new-session', '-d', '-s', sess, '-c', dir, '-x', '200', '-y', '50', claudeCmd([...(resumeId ? ['--resume', resumeId] : []),
    ...(isServer && CFG.serverAll ? ['--append-system-prompt-file', quotePath(SERVER_RULES)] : []), '--permission-mode', (isServer && CFG.serverPermissionMode) || CFG.permissionMode]));
  if (r.status !== 0) { log(`${project}: gagal buat tmux:`, r.stderr.trim()); report(project, t('tmuxFail', { err: r.stderr.trim() })); return false; }
  await sleep(12000); // tunggu tampilan claude siap
  // Folder yang belum pernah dibuka Claude menanyakan "Trust this folder?" (default "No, exit"). Kalau langsung diketik + Enter,
  // sesinya keluar lalu dibuat ulang terus (loop 26 Des). Atas permintaan user (26 Des): pilih "Yes" otomatis untuk folder
  // project di CFG.root, lalu lapor + screenshot. Gagal memilih = lapor, sesi dibiarkan menunggu.
  if (await acceptTrust(project, sess, dir) === false) return false;
  if (!sessionExists(sess)) { log(`${project}: sesi langsung keluar setelah dibuat`); report(project, t('exitedAtStart', { p: project, dir })); return false; }
  return true;
}

// Status RC tidak bisa dibaca dari layar (tulisan "/rc active" cuma di header, hilang tergulung), jadi selalu lewat menu:
// ketik /remote-control → kalau RC sudah nyala muncul menu (Disconnect / Show QR / Continue), kalau belum nyala RC langsung aktif.
const tail = (sess, n = 30) => pane(sess).split('\n').filter(l => l.trim()).slice(-n).join('\n');
const menuOpen = sess => /Disconnect this session/.test(tail(sess));
async function selectMenu(sess, label) {
  for (let i = 0; i < 6; i++) {
    if (new RegExp(`❯\\s*${label}`).test(tail(sess))) { tmux('send-keys', '-t', `=${sess}:`, 'Enter'); await sleep(3000); return true; }
    tmux('send-keys', '-t', `=${sess}:`, 'Up'); await sleep(400);
  }
  return false;
}
async function openRc(sess) {  // hasil: 'menu' (RC sudah nyala, menu terbuka) | 'enabled' (barusan dinyalakan) | 'unknown'
  if (menuOpen(sess)) return 'menu';
  await typeKeys(sess, '/remote-control');
  for (let i = 0; i < 10; i++) {
    await sleep(1500);
    if (menuOpen(sess)) return 'menu';
    if (/remote-control is active/.test(tail(sess, 8))) return 'enabled';
  }
  return 'unknown';
}

async function closeSession(project, force, quiet) {
  const sess = project;
  if (!sessionExists(sess)) { report(project, t('closeNone', { p: project })); log(`${project}: tutup sesi (sudah tidak ada)`); return; }
  if (!force && !isRemoteServer(sess) && !await waitIdle(sess, 60000)) {
    report(project, t('closeBusy', { p: project }), sess);
    log(`${project}: tutup sesi ditunda (sibuk)`); return;
  }
  if (!isRemoteServer(sess)) { // keluar baik-baik dulu (Remote Control ikut putus), baru tmux-nya dimatikan
    tmux('send-keys', '-t', `=${sess}:`, 'Escape'); await sleep(500);
    await typeKeys(sess, '/exit'); await sleep(5000);
  }
  if (sessionExists(sess)) tmux('kill-session', '-t', `=${sess}`);
  await sleep(1000);
  const ok = !sessionExists(sess);
  const st = state[project]; if (st) { st.pendingSince = 0; st.freshAt = 0; save(); }
  if (quiet && ok) { log(`${project}: ${quiet}`); return; }
  report(project, ok ? t('closeOk', { p: project }) : t('closeFail', { p: project, sess }), ok ? undefined : sess);
  log(`${project}: tutup sesi ${ok ? 'ok' : 'gagal'}${force ? ' (paksa)' : ''}`);
}

// ---------- resume / start lewat chat ----------
// Percakapan Claude tersimpan di ~/.claude/projects/<folder dengan / dan . jadi ->/<id>.jsonl
function pastSessions(dir, max = 10) {
  const d = path.join(os.homedir(), '.claude', 'projects', dir.replace(/[^a-zA-Z0-9]/g, '-'));
  let files = [];
  try { files = fs.readdirSync(d).filter(f => f.endsWith('.jsonl')).map(f => ({ f: path.join(d, f), id: f.slice(0, -6), at: fs.statSync(path.join(d, f)).mtimeMs })); } catch { return []; }
  files.sort((a, b) => b.at - a.at);
  const out = [];
  for (const x of files) {
    if (out.length >= max) break;
    // judul: nama dari /rename (custom-title) > judul otomatis (ai-title) > pesan pertama
    let custom = '', ai = '', first = '';
    for (const l of fs.readFileSync(x.f, 'utf8').split('\n')) {
      try {
        if (l.includes('"type":"custom-title"')) custom = JSON.parse(l).customTitle || custom;
        else if (l.includes('"type":"ai-title"')) ai = JSON.parse(l).aiTitle || ai;
        else if (!first && l.includes('"type":"user"')) { const c = JSON.parse(l).message?.content; if (typeof c === 'string') first = c; }
      } catch { /* baris rusak */ }
    }
    if (!custom && !ai && !first) continue; // tanpa percakapan
    out.push({ id: x.id, at: x.at, title: (custom || ai || first).replace(/\s+/g, ' ').slice(0, 70) });
  }
  return out;
}
async function resumeSession(project, arg) {
  const sess = project, dir = projectDir(project), list = pastSessions(dir);
  if (arg === 'list' || arg === 'daftar' || arg === 'ls') {
    report(project, list.length ? t('resumeList', { p: project, items: list.map((x, i) => `${i + 1}. ${x.title} (${when(x.at)})`) }) : t('resumeNone', { p: project }));
    return;
  }
  if (sessionExists(sess)) { report(project, t('resumeRunning', { p: project }), sess); return; }
  if (!fs.existsSync(dir)) { report(project, t('noDir', { dir })); return; }
  const pick = arg ? list[Number(arg) - 1] : list[0];
  if (!pick) { report(project, list.length ? t('resumeBadNum', { p: project, n: list.length }) : t('resumeNone', { p: project })); return; }
  const st = state[project]; st.freshAt = Date.now(); st.wokeAt = Date.now(); save();
  if (!await startSession(project, sess, dir, pick.id)) return;
  await typeKeys(sess, t('resumePrompt', { p: project }));
  log(`${project}: resume ${pick.id}`);
  report(project, t('resumed', { p: project, title: pick.title, when: when(pick.at), sess }));
}
async function startCmd(project) {
  const sess = project, dir = projectDir(project);
  if (sessionExists(sess)) { report(project, t('startRunning', { p: project, sess })); return; }
  if (!fs.existsSync(dir)) { report(project, t('noDir', { dir })); return; }
  const st = state[project]; st.freshAt = Date.now(); st.wokeAt = Date.now(); save();
  if (!await startSession(project, sess, dir)) return;
  await typeKeys(sess, t('startPrompt', { p: project }));
  log(`${project}: sesi baru dibuka dari chat`);
  report(project, t('started', { p: project, sess }));
}

async function remoteControl(project, mode) {
  if (mode === 'close' || mode === 'close-force') return closeSession(project, mode === 'close-force');
  if (mode.startsWith('resume:')) return resumeSession(project, mode.slice(7));
  if (mode === 'start') return startCmd(project);
  const sess = project, dir = projectDir(project);
  if (sessionExists(sess) && isRemoteServer(sess)) { report(project, t('rcServer', { p: project })); return; }
  let fresh = false;
  if (!sessionExists(sess)) {
    if (mode === 'off') { report(project, t('rcOffNoSession', { p: project })); return; }
    if (!fs.existsSync(dir)) { report(project, t('noDir', { dir })); return; }
    if (!await startSession(project, sess, dir)) return;
    fresh = true;
  }
  if (!await waitIdle(sess)) { report(project, t('rcBusy', { p: project, mode }), sess); return; }
  let r = await openRc(sess);
  const link = rcLink(sess);
  if (mode === 'on') {
    if (r === 'menu') { await selectMenu(sess, 'Continue') || tmux('send-keys', '-t', `=${sess}:`, 'Escape'); }
    const ok = r !== 'unknown';
    report(project, ok ? t('rcOn', { p: project, already: r === 'menu', fresh, link }) : t('rcOnUnknown', { p: project, sess }), sess);
    log(`${project}: rc on ${r}${fresh ? ' (sesi baru)' : ''}`);
    return;
  }
  // off
  const wasOff = r === 'enabled';            // barusan malah ternyalakan → tadinya mati, matikan lagi
  if (wasOff) r = await openRc(sess);
  if (r !== 'menu') { tmux('send-keys', '-t', `=${sess}:`, 'Escape'); report(project, t('rcOffMenuFail', { p: project, sess }), sess); log(`${project}: rc off gagal (${r})`); return; }
  const ok = await selectMenu(sess, 'Disconnect this session') && /Remote Control disconnected/.test(tail(sess, 10));
  if (!ok) tmux('send-keys', '-t', `=${sess}:`, 'Escape');
  report(project, ok ? t(wasOff ? 'rcOffAlready' : 'rcOffOk', { p: project }) : t('rcOffFail', { p: project, sess }), sess);
  log(`${project}: rc off ${ok ? 'ok' : 'gagal'}${wasOff ? ' (tadinya mati)' : ''}`);
}

// ---------- dialog izin -> chat ----------
// Contoh layar: "Do you want to proceed?\n❯ 1. Yes\n  2. Yes, and don't ask again ...\n  3. No, and tell Claude ...".
function permDialog(sess) {
  const t = tail(sess, 25);
  if (!/Do you want to/i.test(t) || !/❯\s*\d\.\s/.test(t)) return null;
  const list = [...t.matchAll(/^[\s│]*(?:❯\s*)?(\d)\.\s+(.+?)\s*│?$/gm)].map(m => ({ n: m[1], text: m[2].replace(/\s+/g, ' ').slice(0, 60) }));
  shortcutKeys(list);
  const opts = list.map(o => `${o.n} (${o.key}) = ${o.text}`);
  const q = (t.match(/Do you want to[^\n?]*\??/i) || [''])[0];
  return { sig: q + '|' + t.replace(/\s+/g, ' ').slice(-600), q, opts, list };
}
// Singkatan huruf per pilihan, dibuat dari teks yang muncul (dinamis): huruf awal kata-kata pertama
// ("Yes" -> y, "Yes, and don't ask again ..." -> ya, "No, and tell Claude ..." -> n), diperpanjang kalau bentrok.
function shortcutKeys(list) {
  const used = new Set();
  for (const o of list) {
    const words = o.text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
    let key = '';
    for (let len = 1; len <= Math.max(1, words.length); len++) {
      key = words.slice(0, len).map(w => w[0]).join('') || o.n;
      if (len === 1 && /^(yes|no)$/.test(words[0]) && list.filter(x => x.text.toLowerCase().startsWith(words[0])).length > 1 && words.length > 1 && !o.text.toLowerCase().match(/^(yes|no)\b\W*$/)) continue;
      if (!used.has(key) && !/^\d+$/.test(key)) break;
    }
    while (used.has(key)) key += o.n;
    used.add(key); o.key = key;
  }
  return list;
}
/** Teks balasan -> {n, extra} kalau cocok dengan pilihan dialog: "2", "ya", "n jangan hapus file itu". */
function matchChoice(d, text) {
  const m = text.trim().match(/^(\S+)(?:\s+([\s\S]+))?$/); if (!m) return null;
  const tok = m[1].toLowerCase().replace(/[.,!]+$/, '');
  const o = d.list.find(x => x.n === tok || x.key === tok);
  if (!o) return null;
  // pesan tambahan cuma untuk pilihan "No ..." (Claude kembali ke prompt, pesannya diketik sebagai arahan)
  if (m[2] && !/^no\b/i.test(o.text)) return null;
  return { n: o.n, extra: m[2] || '' };
}
async function relayPermission(project, sess) {
  const d = permDialog(sess); const st = state[project];
  if (!d || st.permSig === d.sig) return;
  st.permSig = d.sig; save();
  log(`${project}: dialog izin dikirim ke chat`);
  report(project, t('permAsk', { p: project, q: d.q, opts: d.opts, first: d.list[0]?.key || 1, noKey: (d.list.find(o => /^no\b/i.test(o.text)) || {}).key || 'n' }), sess);
}
async function answerPermission(project, choice, extra = '') {
  const sess = project;
  if (!sessionExists(sess) || !permDialog(sess)) { report(project, t('permGone', { p: project })); return; }
  tmux('send-keys', '-t', `=${sess}:`, choice); await sleep(3000);
  const still = permDialog(sess);
  log(`${project}: izin dijawab ${choice}${still ? ' (dialog masih ada)' : ''}`);
  state[project].permSig = still ? state[project].permSig : null; save();
  if (!still && extra) { // arahan untuk Claude setelah memilih No
    tmux('send-keys', '-t', `=${sess}:`, '-l', extra); await sleep(500); tmux('send-keys', '-t', `=${sess}:`, 'Enter');
    log(`${project}: arahan setelah No diketik`);
  }
  if (still) report(project, t('permStill', { choice }), sess);
}
const lastPane = {}; // isi layar terakhir per sesi (cuma di memori)
// Sesi diam (tidak sibuk & layar tidak berubah) lebih dari batas -> keluar baik-baik + tmux ditutup.
async function checkIdle(p) {
  const limit = idleClose[p]; const st = state[p];
  if (!limit || !sessionExists(p) || isRemoteServer(p)) return;
  const scr = pane(p);
  if (/esc to interrupt/i.test(scr) || scr !== lastPane[p] || permDialog(p)) { lastPane[p] = scr; st.activeAt = Date.now(); return; }
  const last = Math.max(st.activeAt || 0, st.wokeAt || 0, st.lastEventAt || 0);
  if (Date.now() - last < limit || st.pendingSince) return;
  st.activeAt = Date.now(); save();
  await closeSession(p, false, `sesi ditutup otomatis (diam ${Math.round(limit / 60000)} menit)`);
}

async function wake(project) {
  const st = state[project];
  const dir = projectDir(project);
  if (!fs.existsSync(dir)) { log(`${project}: folder ${dir} tidak ada`); report(project, t('wakeNoDir', { dir })); st.pendingSince = 0; save(); return; } // lapor sekali, bukan tiap tick
  if (st.day !== today()) { st.day = today(); st.wakes = 0; }
  if (st.wakes >= CFG.maxPerDay) {
    if (!st.limitNoticed) { report(project, t('limit', { max: CFG.maxPerDay, p: project })); st.limitNoticed = true; }
    if (!st.limitLogged) { log(`${project}: batas harian habis`); st.limitLogged = true; save(); }
    return;
  }
  st.wakes++; st.limitNoticed = false; st.limitLogged = false; st.wokeAt = Date.now(); save();

  const sess = project; // nama sesi tmux = nama folder project
  let fresh = false;
  if (sessionExists(sess) && isRemoteServer(sess)) {
    report(project, t('wakeRcServer', { p: project }));
    log(`${project}: sesi claude remote-control (server), tidak bisa diketik`);
    return;
  }
  if (sessionExists(sess) && await acceptTrust(project, sess, dir) === false) { st.pendingSince = 0; save(); return; } // jangan diketik: Enter = "No, exit"
  if (sessionExists(sess) && permDialog(sess)) { // sesi sedang menunggu izin: perintahnya diketik nanti setelah dijawab
    st.wakes--; st.pendingSince = Date.now(); save(); await relayPermission(project, sess); return;
  }
  if (!sessionExists(sess)) {
    // Sesi baru yang dibuat < 5 menit lalu sudah hilang lagi: jangan dibuat ulang terus, tunggu perintah baru
    if (st.freshAt && Date.now() - st.freshAt < 5 * 60000 && !((st.lastEventAt || 0) > st.freshAt)) {
      if (!st.loopNoticed) { st.loopNoticed = true; log(`${project}: sesi baru hilang lagi, berhenti mencoba`); report(project, t('loop', { p: project, dir })); }
      st.pendingSince = 0; save(); return;
    }
    st.freshAt = Date.now(); st.loopNoticed = false; save();
    if (!await startSession(project, sess, dir)) { st.pendingSince = 0; save(); return; }
    fresh = true;
    if (CFG.autoRc) { await typeKeys(sess, '/remote-control'); await sleep(6000); }
  }
  report(project, fresh ? t('wokeFresh', { p: project, sess, autoRc: CFG.autoRc }) : t('wokeNudge', { p: project, sess }));
  const prompt = t('prompt', { p: project, server: project === CFG.serverProject });
  tmux('send-keys', '-t', `=${sess}:`, '-l', prompt);
  await sleep(500);
  tmux('send-keys', '-t', `=${sess}:`, 'Enter');
  log(`${project}: dibangunkan (${fresh ? 'sesi baru' : 'sesi lama'}, ${st.wakes}/${CFG.maxPerDay} hari ini)`);
}

let started = false;
async function tick() {
  for (const p of CFG.projects) {
    if (!state[p]) { // project baru (repo baru di /root): perintah yang sudah masuk tetap dibangunkan
      state[p] = { offset: lines(path.join(LOGS, `${p}.events`)), pendingSince: 0, wokeAt: 0, day: today(), wakes: 0 };
      if (started) { log(`${p}: project baru dikenali`); await checkUnread(p); }
    }
    const st = state[p];
    const evFile = path.join(LOGS, `${p}.events`);
    const n = lines(evFile);
    if (n > st.offset) {
      const fresh = fs.readFileSync(evFile, 'utf8').split('\n').filter(Boolean).slice(st.offset);
      st.offset = n; save();
      let other = false;
      for (const l of fresh) {
        const msgs = l.replace(/^\[[^\]]*\][^:]*:\s*/, '').split(' | ');
        const cmds = msgs.map(rcCommand);
        // jawaban dialog izin: nomor / singkatan huruf (+ pesan untuk No), cuma kalau sesi itu memang sedang menunggu izin
        const dlg = sessionExists(p) ? permDialog(p) : null;
        const picks = msgs.map((m, i) => (!cmds[i] && dlg) ? matchChoice(dlg, m) : null);
        picks.forEach((pk, i) => { if (pk) cmds[i] = 'perm:' + pk.n; });
        for (let i = 0; i < cmds.length; i++) if (cmds[i]?.startsWith('perm:')) await answerPermission(p, cmds[i].slice(5), picks[i]?.extra || '').catch(e => log(`${p}: izin error`, e.message));
        else if (cmds[i]) { const c = cmds[i]; log(`${p}: perintah ${c.startsWith('close') ? 'tutup sesi' : /^(resume|start)/.test(c) ? c : 'rc ' + c}`); await remoteControl(p, c).catch(e => log(`${p}: rc error`, e.message)); }
        if (cmds.some(c => !c)) other = true;
      }
      if (other) { st.lastEventAt = Date.now(); if (!st.pendingSince) st.pendingSince = Date.now(); }
      else await api(`/read/${p}`, 'POST').catch(() => {}); // cuma perintah rc: sudah ditangani waker
      save();
    }
    if (CFG.relayPermission && sessionExists(p)) await relayPermission(p, p).catch(e => log(`${p}: izin error`, e.message));
    await checkIdle(p).catch(e => log(`${p}: idle error`, e.message));
    if (!st.pendingSince || Date.now() - st.pendingSince < CFG.graceMs) continue;
    let unread;
    try { ({ unread } = await api(`/unread/${p}`)); } catch (e) { continue; } // gateway mati: coba lagi nanti
    if (!unread) { st.pendingSince = 0; save(); continue; }      // sudah dibaca sesi = ditangani
    // Baru dibangunkan untuk perintah yang sama dan sesinya masih hidup: beri waktu, jangan dicolek ulang.
    // Ada perintah BARU sesudah dibangunkan, atau sesinya sudah tidak ada (dimatikan/crash): bangunkan lagi.
    const newSinceWake = (st.lastEventAt || 0) > (st.wokeAt || 0);
    if (st.wokeAt && Date.now() - st.wokeAt < CFG.cooldownMs && !newSinceWake && sessionExists(p)) continue;
    await wake(p).catch(e => log(`${p}: error`, e.message));
  }
}

log(`mulai: project ${CFG.projects.join(', ')}, jeda ${CFG.graceMs / 1000} dtk, maks ${CFG.maxPerDay}/hari, mode izin ${CFG.permissionMode}`);
log(`Remote Control otomatis di sesi baru: ${CFG.autoRc ? 'ya' : 'tidak (pakai "rc on")'}`);
log(`@${CFG.serverProject || '-'} -> ${CFG.serverProject ? projectDir(CFG.serverProject) : 'mati'}; tutup otomatis: ${Object.entries(idleClose).map(([k, v]) => `${k} ${v / 60000} mnt`).join(', ') || '-'}; teruskan dialog izin: ${CFG.relayPermission ? 'ya' : 'tidak'}`);
for (const p of CFG.projects) if (state[p]) state[p].offset = lines(path.join(LOGS, `${p}.events`)); // abaikan event lama saat start
// ...tapi perintah yang belum dibaca sesi mana pun (mis. masuk saat waker mati / project baru ditambah) tetap dibangunkan
async function checkUnread(p) {
  try {
    const { unread } = await api(`/unread/${p}`);
    if (unread) {
      const st = (state[p] ||= { offset: lines(path.join(LOGS, `${p}.events`)), pendingSince: 0, wokeAt: 0, day: today(), wakes: 0 });
      st.pendingSince = st.lastEventAt = Date.now();
      log(`${p}: ${unread} pesan belum dibaca, akan dibangunkan`);
    }
  } catch { /* gateway belum siap */ }
}
for (const p of CFG.projects) await checkUnread(p);
started = true;
save();
while (true) { await tick().catch(e => log('error:', e.message)); await sleep(5000); }
