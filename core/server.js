// WA Gateway — satu sesi WhatsApp (Baileys) dipakai bareng semua project/klien.
//
// MODE DISPATCH (DISPATCH=1, instance data/dispatch): router pesan antara pemilik dan semua sesi
// Claude. Kontak dengan "project": "*" dipakai semua project. Pesan masuk diarahkan ke project lewat:
//   1) awalan "@<project>" (mis. "@project-a cek log"), 2) membalas (quote) pesan dari project itu,
//   3) project terakhir yang dipakai dalam DISPATCH_STICKY_MIN menit (enak untuk kirim foto susulan).
// DISPATCH_STRICT=1: cuma 1) dan 2); pesan lain didiamkan tanpa balasan petunjuk (nomor dipakai bareng bot lain).
// Pesan keluar otomatis diawali "@<project>" di baris pertama. Project yang sah: DISPATCH_PROJECTS.
//
// MASUK : pesan dari kontak di contacts.json ditulis ke
//           logs/<project>.log     : semua pesan (riwayat lengkap, termasuk pesan keluar)
//           logs/<project>.events  : satu baris per rombongan pesan masuk (ditunggu jeda acak
//                                    sampai kontak berhenti ngetik) -> dipakai wait-event.sh untuk
//                                    membangunkan sesi agen (Claude Code) project itu.
// KELUAR: POST /send/<project>  -> "sedang mengetik..." dengan jeda manusiawi, lalu kirim.
//         Tujuan SELALU diambil dari contacts.json (agen tidak bisa kirim ke nomor sembarang).
// Pesan yang kamu ketik sendiri dari HP/WA Web ke kontak terdaftar dicatat "Saya (manual)",
// supaya agen tahu kamu sudah membalas dan tidak dobel.
//
// Pengirim tak dikenal (chat pribadi) dicatat jid + nama saja (tanpa isi) di logs/_senders.log.
import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, downloadMediaMessage, Browsers, generateMessageIDV2 } from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import pino from 'pino';
import fs from 'fs';
import path from 'path';
import http from 'http';
import { fileURLToPath } from 'url';
import os from 'os';
import { projectList } from './projects.js';
import { t, stamp, currentLang } from './i18n.js';

// Kode di core/, data per instance (auth, logs, .env, contacts.json, state.json) di WA_DATA (mis. data/gateway).
const CODE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.resolve(process.env.WA_DATA || path.join(CODE_DIR, '..', 'data', process.env.WA_INSTANCE || 'gateway'));
fs.mkdirSync(DIR, { recursive: true });
try { process.loadEnvFile(path.join(DIR, '.env')); } catch { /* .env opsional */ }

const env = (k, d) => (process.env[k] ?? '') === '' ? d : process.env[k];
const num = (k, d) => Number(env(k, d));
const CFG = {
  host: env('HOST', '127.0.0.1'),
  port: num('PORT', 3917),
  token: env('GATEWAY_TOKEN', ''),
  // Jeda sebelum rombongan pesan masuk dijadikan event (dihitung ulang tiap ada pesan susulan).
  // Acak: obrolan lagi aktif = cepat, chat baru / sudah lama sepi = lebih lama. DEBOUNCE_MS diisi = jeda tetap.
  debounceFixed: env('DEBOUNCE_MS', '') === '' ? null : num('DEBOUNCE_MS', 45000),
  debActiveMin: num('DEBOUNCE_ACTIVE_MIN', env('DISPATCH', '0') === '1' ? 30000 : 5000),
  debActiveMax: num('DEBOUNCE_ACTIVE_MAX', 90000),
  debIdleMin: num('DEBOUNCE_IDLE_MIN', 120000),
  debIdleMax: num('DEBOUNCE_IDLE_MAX', 300000),
  burstMinMs: num('BURST_MIN_MS', 8000),          // bubble susulan: tunggu lagi segini sejak bubble terakhir
  burstMaxMs: num('BURST_MAX_MS', 15000),
  activeWindowMs: num('ACTIVE_WINDOW_MS', 600000), // ada obrolan dalam 10 menit terakhir = aktif
  sendEnabled: env('SEND_ENABLED', '1') !== '0',
  maxPerHour: num('MAX_PER_HOUR', 20),          // per project
  typeMsPerChar: num('TYPE_MS_PER_CHAR', 180),
  typeMinMs: num('TYPE_MIN_MS', 2500),
  typeMaxMs: num('TYPE_MAX_MS', 45000),
  gapMinMs: num('GAP_MIN_MS', 3000),            // jeda antar pesan beruntun
  gapMaxMs: num('GAP_MAX_MS', 8000),
  dispatch: env('DISPATCH', '0') === '1',
  // + project server (@claude, ditangani dispatch-waker); SERVER_PROJECT kosong = mati
  projectsEnv: [...env('DISPATCH_PROJECTS', '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean),
    ...(env('DISPATCH', '0') === '1' && env('SERVER_PROJECT', 'claude') ? [env('SERVER_PROJECT', 'claude').toLowerCase()] : [])],
  stickyMs: num('DISPATCH_STICKY_MIN', 30) * 60000,
  strict: env('DISPATCH_STRICT', '0') === '1',
};

const LOGS = path.join(DIR, 'logs');
const MEDIA = path.join(LOGS, 'media');
fs.mkdirSync(MEDIA, { recursive: true });

// contacts.json: { "<nomor/jid/lid>": { "name": "...", "project": "..." }, ... }
// Kunci boleh nomor (628xx), jid (628xx@s.whatsapp.net), lid (12345@lid) atau grup (1203...@g.us;
// cuma gateway, bukan dispatch: semua pesan grup itu diteruskan dengan nama pengirimnya, grup lain diabaikan). Dibaca ulang tiap dipakai,
// jadi bisa diedit tanpa restart.
const loadContacts = () => {
  try { return JSON.parse(fs.readFileSync(path.join(DIR, 'contacts.json'), 'utf8')); } catch { return {}; }
};
// Simpan aman: tulis ke file sementara lalu ganti (file tidak pernah setengah jadi)
const saveContacts = c => {
  const f = path.join(DIR, 'contacts.json');
  fs.writeFileSync(f + '.tmp', JSON.stringify(c, null, 2) + '\n');
  fs.renameSync(f + '.tmp', f);
};
// "0812-3456 789" / "+62 812..." -> "62812..."; jid/lid dibiarkan
const normalizeKey = raw => {
  const s = String(raw || '').trim();
  if (/^[\d:]+@(s\.whatsapp\.net|lid)$/.test(s) || /^[\d-]+@g\.us$/.test(s)) return s;
  let d = s.replace(/[\s\-().+]/g, '');
  if (!/^\d+$/.test(d)) return null;
  // nomor lokal 08xx -> kode negara COUNTRY_CODE (mis. 62); tanpa COUNTRY_CODE nomor wajib diawali kode negara
  if (d.startsWith('0')) { const cc = String(process.env.COUNTRY_CODE || '').replace(/\D/g, ''); if (!cc) return null; d = cc + d.slice(1); }
  return d.length >= 8 && d.length <= 16 ? d : null;
};
const bare = (jid = '') => String(jid).split('@')[0].split(':')[0];
const isGroup = jid => String(jid).endsWith('@g.us');
// Grup yang pernah kirim pesan (untuk diurutkan di pilihan kontak UI), cuma di memori
const groupSeen = {};
let groupCache = { at: 0, list: [] };
async function listGroups() {
  if (!connected || !sock || CFG.dispatch) return [];
  if (Date.now() - groupCache.at < 300_000) return groupCache.list;
  const all = await sock.groupFetchAllParticipating().catch(e => { log('gagal ambil daftar grup:', e.message); return null; });
  if (all) groupCache = { at: Date.now(), list: Object.values(all).map(g => ({ key: g.id, name: g.subject || '' })) };
  return groupCache.list;
}
const findContact = (contacts, ids) => {
  for (const id of ids) {
    if (contacts[id]) return [id, contacts[id]];
    if (contacts[bare(id)]) return [bare(id), contacts[bare(id)]];
  }
  return [null, null];
};

// ---------- chat terbaru (untuk memilih kontak di UI) ----------
// logs/recent-chats.json: { "<nomor atau lid>": { name, lid, last } } — tanpa isi pesan.
// Diisi dari semua chat pribadi (masuk & keluar, terdaftar atau tidak).
const RECENT_FILE = path.join(DIR, 'logs', 'recent-chats.json');
const RECENT_MAX = 300;
let recent = null;
function loadRecent() {
  if (recent) return recent;
  try { recent = JSON.parse(fs.readFileSync(RECENT_FILE, 'utf8')); return recent; } catch { recent = {}; }
  // Pertama kali: isi dari _senders.log lama ("[waktu] jid / jid — nama")
  try {
    const lines = fs.readFileSync(path.join(DIR, 'logs', '_senders.log'), 'utf8').split('\n');
    for (const l of lines) {
      const m = l.match(/^\[([^\]]+)\] (.+?) — (.*)$/);
      if (!m) continue;
      const t = Date.parse(m[1].replace(' ', 'T') + '+07:00');
      noteRecent(m[2].split(' / '), m[3] === '?' ? '' : m[3], Number.isNaN(t) ? 0 : t, false);
    }
    saveRecent();
  } catch { /* belum ada log lama */ }
  return recent;
}
function saveRecent() {
  const entries = Object.entries(recent).sort((a, b) => b[1].last - a[1].last).slice(0, RECENT_MAX);
  recent = Object.fromEntries(entries);
  fs.writeFileSync(RECENT_FILE + '.tmp', JSON.stringify(recent, null, 1));
  fs.renameSync(RECENT_FILE + '.tmp', RECENT_FILE);
}
function noteRecent(ids, name, when = Date.now(), save = true) {
  const r = loadRecent();
  const pn = ids.find(i => i.endsWith('@s.whatsapp.net'));
  const lid = ids.find(i => i.endsWith('@lid'));
  const key = pn ? bare(pn) : lid ? `${bare(lid)}@lid` : null;
  if (!key) return;
  // Kalau sebelumnya cuma tahu lid, pindahkan ke nomor biasa
  if (pn && lid && r[`${bare(lid)}@lid`]) { r[key] = { ...r[`${bare(lid)}@lid`], ...r[key] }; delete r[`${bare(lid)}@lid`]; }
  const prev = r[key] || {};
  r[key] = { name: name || prev.name || '', lid: lid ? `${bare(lid)}@lid` : prev.lid || '', last: Math.max(prev.last || 0, when) };
  if (save) saveRecent();
}

const log = (...a) => console.log(`[${stamp()}]`, ...a);
const append = (file, line) => fs.appendFileSync(path.join(LOGS, file), line + '\n');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const oneLine = s => String(s).replace(/\s+/g, ' ').trim();

function unwrap(m) {
  return m?.ephemeralMessage?.message || m?.viewOnceMessage?.message || m?.viewOnceMessageV2?.message
    || m?.documentWithCaptionMessage?.message || m || {};
}
function textOf(m) {
  const inner = unwrap(m);
  return inner.conversation || inner.extendedTextMessage?.text || inner.imageMessage?.caption || inner.videoMessage?.caption
    || inner.documentMessage?.caption || (inner.reactionMessage?.text && `(reaksi ${inner.reactionMessage.text})`) || '';
}
function mediaKind(m) {
  const inner = unwrap(m);
  if (inner.imageMessage) return ['foto', 'jpg'];
  if (inner.videoMessage) return ['video', 'mp4'];
  if (inner.audioMessage) return ['voice note', 'ogg'];
  if (inner.documentMessage) return ['dokumen', (inner.documentMessage.fileName || 'file').split('.').pop()];
  if (inner.stickerMessage) return ['stiker', null];
  return [null, null];
}

// ---------- status per kontak ----------
const unread = {};        // project -> [message keys] belum ditandai dibaca
const lastJid = {};       // kunci contacts -> jid terakhir kontak itu menghubungi (dipakai untuk membalas)
const lastIn = {};        // kunci contacts -> waktu pesan masuk terakhir
const lastManual = {};    // kunci contacts -> waktu kamu membalas manual terakhir
const sentIds = new Set(); // id pesan yang dikirim gateway (supaya tidak tercatat sebagai manual)
// ---------- mode dispatch ----------
const SENTMAP_FILE = path.join(DIR, 'logs', 'sent-map.json'); // id pesan keluar -> project (untuk balasan quote)
let sentMap = {};
try { sentMap = JSON.parse(fs.readFileSync(SENTMAP_FILE, 'utf8')); } catch { /* belum ada */ }
function rememberSent(id, project) {
  if (!CFG.dispatch || !id) return;
  sentMap[id] = project;
  const keys = Object.keys(sentMap);
  if (keys.length > 3000) for (const k of keys.slice(0, keys.length - 3000)) delete sentMap[k];
  try { fs.writeFileSync(SENTMAP_FILE + '.tmp', JSON.stringify(sentMap)); fs.renameSync(SENTMAP_FILE + '.tmp', SENTMAP_FILE); } catch { /* abaikan */ }
}
const sticky = {}; // kunci kontak -> { project, at }
// mode dispatch: project = DISPATCH_PROJECTS + repo git di PROJECTS_DIR (default folder home), dibaca ulang tiap 30 dtk
const projects = projectList(CFG.projectsEnv, CFG.dispatch ? env('PROJECTS_DIR', env('DISPATCH_PROJECTS_DIR', os.homedir())) : '');
Object.defineProperty(CFG, 'projects', { get: projects, enumerable: true });
const knownProject = p => !CFG.projects.length || CFG.projects.includes(p);
// project kontak: "*" (semua), satu nama, atau daftar "project-a,project-b"
const contactProjects = c => String(c?.project || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
const serves = (c, p) => { const l = contactProjects(c); return l.includes('*') || l.includes(p); };
// Penerima laporan project p, urut prioritas (urutan contacts.json, bisa dinaik/turunkan di UI):
// kontak yang menyebut p secara khusus selalu dapat; kontak "*" cuma dapat kalau belum ada penerima di atasnya.
function recipientsFor(contacts, p) {
  const out = [];
  for (const [key, c] of Object.entries(contacts)) {
    const l = contactProjects(c);
    if (l.includes(p)) out.push([key, c]);
    else if (l.includes('*') && !out.length) out.push([key, c]);
  }
  return out;
}
function quotedId(m) {
  const inner = unwrap(m);
  for (const v of Object.values(inner)) { const id = v?.contextInfo?.stanzaId; if (id) return id; }
  return null;
}
// -> { project, text } atau { project: null, reason }
function routeDispatch(key, contact, msg, text) {
  const mm = String(text || '').match(/^\s*@([\w-]+)\b[\s:,-]*([\s\S]*)$/);
  if (mm) {
    const p = mm[1].toLowerCase();
    if (!knownProject(p) || !serves(contact, p)) return { project: null, reason: t('unknownProject', { p }) };
    sticky[key] = { project: p, at: Date.now() };
    return { project: p, text: mm[2].trim() };
  }
  const q = quotedId(msg.message);
  if (q && sentMap[q] && serves(contact, sentMap[q])) { sticky[key] = { project: sentMap[q], at: Date.now() }; return { project: sentMap[q], text }; }
  if (CFG.strict) return { project: null, reason: t('noPrefix'), quiet: true };
  const st = sticky[key];
  if (st && Date.now() - st.at < CFG.stickyMs && serves(contact, st.project)) { st.at = Date.now(); return { project: st.project, text }; }
  const own = contactProjects(contact);
  if (own.length === 1 && own[0] !== '*') return { project: own[0], text }; // kontak cuma pegang 1 project
  return { project: null, reason: t('noPrefix') };
}
const sendLog = {};       // project -> [timestamp kirim] untuk batas per jam
let sock = null;
let connected = false;
const startedAt = Date.now();

// ---------- status koneksi (dikendalikan dari UI) ----------
// status: stopped | connecting | qr | connected | logged_out
let status = 'stopped';
let qrText = null;
let reconnectTimer = null;
const AUTH_DIR = path.join(DIR, 'auth');
const STATE_FILE = path.join(DIR, 'state.json');
const loadState = () => { try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return { run: true }; } };
const saveState = s => fs.writeFileSync(STATE_FILE, JSON.stringify(s));
let wantRun = loadState().run !== false; // Stop dari UI diingat walau proses di-restart

// ---------- rombongan pesan masuk -> satu baris .events ----------
const pending = {};
const lastActivity = {}; // project -> waktu obrolan terakhir (pesan masuk, balasan agen, balasan manual)
const lastOut = {};      // project -> waktu balasan terakhir kita (agen/manual), untuk mengukur kecepatan balas kontak
const lastInAt = {};     // project -> waktu pesan masuk terakhir
// Obrolan aktif: ikuti tempo kontak (orang cenderung menyamakan kecepatan balas dengan lawan chatnya).
// Jeda = waktu kontak membalas pesan terakhir kita x 0,5-1, dibatasi DEBOUNCE_ACTIVE_MIN..MAX. DEBOUNCE_MS = jeda tetap.
function debounceFor(active, replyMs) {
  if (CFG.debounceFixed != null) return CFG.debounceFixed;
  if (!active) return rand(CFG.debIdleMin, CFG.debIdleMax);
  if (replyMs == null) return rand(CFG.debActiveMin, CFG.debActiveMax);
  return Math.min(CFG.debActiveMax, Math.max(CFG.debActiveMin, replyMs * rand(0.5, 1)));
}
function queueEvent(project, name, line) {
  let p = pending[project];
  if (!p) {
    // aktif/sepi ditentukan dari obrolan SEBELUM rombongan ini
    const active = Date.now() - (lastActivity[project] || 0) < CFG.activeWindowMs;
    // kecepatan balas kontak = dari balasan terakhir kita sampai pesan ini (cuma kalau kita yang terakhir bicara)
    const replyMs = lastOut[project] && lastOut[project] >= (lastInAt[project] || 0) ? Date.now() - lastOut[project] : null;
    p = pending[project] = { name, lines: [], timer: null, active, due: 0 };
    p.due = Date.now() + debounceFor(active, replyMs);
    log(`chat masuk ${project} (${active ? 'obrolan aktif' : 'chat baru'}${replyMs != null && active ? `, dia balas ${Math.round(replyMs / 1000)} dtk` : ''}), tunggu ${Math.round((p.due - Date.now()) / 1000)} dtk`);
  } else if (CFG.debounceFixed == null) {
    // bubble susulan: beri waktu dia selesai ngetik (8-15 dtk sejak bubble terakhir), tapi tidak lebih cepat dari jadwal awal
    p.due = Math.max(p.due, Date.now() + rand(CFG.burstMinMs, CFG.burstMaxMs));
  }
  lastActivity[project] = Date.now();
  lastInAt[project] = Date.now();
  p.lines.push(line);
  clearTimeout(p.timer);
  const wait = Math.max(0, p.due - Date.now());
  p.timer = setTimeout(() => {
    const summary = oneLine(p.lines.join(' | ')).slice(0, 1500);
    append(`${project}.events`, `[${stamp()}] ${p.name} (${t('msgs', { n: p.lines.length })}): ${summary}`);
    log(`event -> ${project}.events (${p.lines.length} pesan)`);
    delete pending[project];
  }, wait);
}

// ---------- kirim ----------
function resolveTarget(project, to) {
  const contacts = loadContacts();
  if (CFG.dispatch && !knownProject(project)) throw httpErr(400, `project "${project}" tidak ada di DISPATCH_PROJECTS`);
  const mine = Object.entries(contacts).filter(([, c]) => c.project === project || (CFG.dispatch && serves(c, project)));
  if (!mine.length) throw httpErr(404, `tidak ada kontak untuk project "${project}" di contacts.json`);
  let hit;
  if (to) hit = mine.find(([k, c]) => k === to || bare(k) === bare(to) || c.name?.toLowerCase() === String(to).toLowerCase());
  else if (mine.length === 1) hit = mine[0];
  else throw httpErr(400, `project "${project}" punya ${mine.length} kontak, isi "to" dengan nama/nomornya: ${mine.map(([, c]) => c.name).join(', ')}`);
  if (!hit) throw httpErr(404, `kontak "${to}" bukan milik project "${project}"`);
  const [key, c] = hit;
  const jid = lastJid[key] || (key.includes('@') ? key : `${bare(key)}@s.whatsapp.net`);
  // Status "mengetik" ke chat @lid sering tidak tampil di HP penerima (Baileys 7): kirim ke semua alamat kontak ini
  const pnJid = /^\d+$/.test(bare(key)) && !key.endsWith('@lid') && !isGroup(key) ? `${bare(key)}@s.whatsapp.net` : null;
  const typingJids = [...new Set([jid, pnJid, c.lid].filter(Boolean))];
  return { key, contact: c, jid, typingJids };
}

const queues = {}; // project -> Promise (antrian kirim berurutan)
let idleTimer = null;
function enqueue(project, job) {
  const prev = queues[project] || Promise.resolve();
  const next = prev.catch(() => {}).then(job);
  queues[project] = next;
  return next;
}

async function humanSend(project, target, body) {
  if (!connected || !sock) throw httpErr(503, 'WhatsApp belum terhubung');
  const { jid, key, contact, typingJids } = target;

  // Batas per jam (rem anti-ban)
  const now = Date.now();
  const times = (sendLog[project] || []).filter(t => now - t < 3600_000);
  if (times.length >= CFG.maxPerHour) throw httpErr(429, `batas ${CFG.maxPerHour} pesan/jam untuk ${project} tercapai`);

  let content, textForLog, len;
  if (body.image || body.document) {
    const p = body.image || body.document;
    if (!fs.existsSync(p)) throw httpErr(400, `file tidak ada: ${p}`);
    const buf = fs.readFileSync(p);
    let caption = body.caption || body.text || '';
    if (CFG.dispatch) caption = caption ? `@${project}\n${caption}` : `@${project}`;
    content = body.image
      ? { image: buf, caption }
      : { document: buf, fileName: body.fileName || path.basename(p), mimetype: body.mimetype || 'application/octet-stream', caption };
    textForLog = `[${body.image ? 'foto' : 'dokumen'} ${path.basename(p)}]${caption ? ' ' + caption : ''}`;
    len = caption.length + 40;
  } else {
    let text = String(body.text || '').trim();
    if (!text) throw httpErr(400, 'isi "text" kosong');
    if (CFG.dispatch) text = `@${project}\n${text}`;
    content = { text };
    textForLog = text;
    len = text.length;
  }

  // Kalau ada pesan kontak yang belum ditandai dibaca, baca dulu (orang membaca sebelum membalas)
  // (mode dispatch tidak: "belum dibaca" dipakai waker sebagai tanda belum ada sesi yang menangani)
  const keys = CFG.dispatch ? [] : (unread[project] || []);
  if (keys.length) { await sock.readMessages(keys).catch(() => {}); delete unread[project]; }

  clearTimeout(idleTimer);
  await sock.sendPresenceUpdate('available').catch(() => {});
  const tj = typingJids?.length ? [...typingJids] : [jid];
  // WhatsApp baru menampilkan "mengetik" lewat alamat @lid: cari LID dari nomor HP kalau belum ada
  if (!tj.some(j => j.endsWith('@lid'))) {
    const pn = tj.find(j => j.endsWith('@s.whatsapp.net'));
    const lid = pn && await sock.signalRepository?.lidMapping?.getLIDForPN(pn).catch(() => null);
    if (lid) tj.push(lid);
  }
  const presence = (type, to) => sock.sendPresenceUpdate(type, to).catch(e => log(`gagal status ${type} -> ${to}:`, e.message));
  for (const to of tj) await sock.presenceSubscribe(to).catch(() => {});
  let left = Math.min(CFG.typeMaxMs, Math.max(CFG.typeMinMs, len * CFG.typeMsPerChar * rand(0.8, 1.25)));
  log(`mengetik ${Math.round(left / 1000)} dtk -> ${tj.join(', ')}`);
  while (left > 0) {                       // status "mengetik" kedaluwarsa sendiri, jadi diperbarui berkala
    for (const to of tj) await presence('composing', to);
    const step = Math.min(left, 8000);
    await sleep(step);
    left -= step;
  }
  for (const to of tj) await presence('paused', to);
  // id dibuat duluan & dicatat sebelum kirim: Baileys bisa mengabarkan pesan keluar sebelum sendMessage selesai
  const messageId = generateMessageIDV2(sock.user?.id);
  sentIds.add(messageId);
  const sent = await sock.sendMessage(jid, content, { messageId });
  if (sent?.key?.id) sentIds.add(sent.key.id);
  rememberSent(messageId, project); rememberSent(sent?.key?.id, project);
  (sendLog[project] = times).push(Date.now());
  lastActivity[project] = lastOut[project] = Date.now();
  append(`${project}.log`, `[${stamp()}] Saya (agen) -> ${contact.name}: ${textForLog}`);
  log(`terkirim -> ${project}/${contact.name} (${len} karakter)`);

  // jeda sebelum pesan berikutnya di antrian; tampil offline lagi kalau antrian sudah kosong
  await sleep(rand(CFG.gapMinMs, CFG.gapMaxMs));
  idleTimer = setTimeout(() => sock?.sendPresenceUpdate('unavailable').catch(() => {}), 5000);
  return { id: sent?.key?.id, to: contact.name, key };
}

// ---------- HTTP ----------
function httpErr(code, msg) { const e = new Error(msg); e.code = code; return e; }
const reply = (res, code, obj) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj) + '\n');
};
const readBody = req => new Promise((ok, fail) => {
  let s = '';
  req.on('data', c => { s += c; if (s.length > 1e6) { fail(httpErr(413, 'body terlalu besar')); req.destroy(); } });
  req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { fail(httpErr(400, 'body harus JSON')); } });
});

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    let m;
    // Halaman UI sendiri bebas dibuka; semua aksi/data di baliknya tetap butuh token (kalau diisi)
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/ui')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(fs.readFileSync(path.join(CODE_DIR, 'ui.html')));
    }
    if (CFG.token && url.pathname !== '/health' && req.headers.authorization !== `Bearer ${CFG.token}`) throw httpErr(401, 'token salah');

    if (req.method === 'GET' && url.pathname === '/health') {
      return reply(res, 200, { connected, status, me: sock?.user?.id || null, sendEnabled: CFG.sendEnabled, uptimeMin: Math.round((Date.now() - startedAt) / 60000) });
    }

    // ----- kendali dari UI -----
    if (req.method === 'GET' && url.pathname === '/api/status') {
      const contacts = loadContacts();
      const outFile = path.join(LOGS, 'listener.out');
      return reply(res, 200, {
        status, connected, wantRun,
        me: connected ? { id: sock?.user?.id, name: sock?.user?.name } : null,
        qr: status === 'qr' && qrText ? await QRCode.toDataURL(qrText, { width: 320, margin: 2 }) : null,
        hasSession: fs.existsSync(path.join(AUTH_DIR, 'creds.json')),
        sendEnabled: CFG.sendEnabled,
        dispatch: CFG.dispatch, instance: path.basename(DIR), lang: currentLang(), strict: CFG.strict, countryCode: String(process.env.COUNTRY_CODE || '').replace(/\D/g, ''),
        uptimeMin: Math.round((Date.now() - startedAt) / 60000),
        contacts: Object.entries(contacts).map(([key, c]) => ({ key, name: c.name, project: c.project })),
        log: fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8').trimEnd().split('\n').slice(-15) : [],
      });
    }
    // Chat terbaru untuk dipilih saat tambah kontak (yang sudah terdaftar ditandai)
    if (req.method === 'GET' && url.pathname === '/api/recent') {
      const contacts = loadContacts();
      const list = Object.entries(loadRecent()).map(([key, r]) => {
        const [ck, c] = findContact(contacts, [key, r.lid].filter(Boolean));
        return { key, name: r.name, lid: r.lid || null, last: r.last, registered: c ? { key: ck, name: c.name, project: c.project } : null };
      });
      for (const g of await listGroups()) {
        const c = contacts[g.key];
        list.push({ key: g.key, name: g.name, group: true, lid: null, last: groupSeen[g.key] || 0, registered: c ? { key: g.key, name: c.name, project: c.project } : null });
      }
      list.sort((a, b) => b.last - a.last);
      return reply(res, 200, { list });
    }
    if (req.method === 'POST' && url.pathname === '/api/start') { await startWA(); return reply(res, 200, { ok: true, status }); }
    if (req.method === 'POST' && url.pathname === '/api/stop') { stopWA(); return reply(res, 200, { ok: true, status }); }
    if (req.method === 'POST' && url.pathname === '/api/logout') { await logoutWA(); return reply(res, 200, { ok: true, status }); }

    // Tambah / ubah kontak: { key (nomor/jid/lid), name, project, oldKey? }
    if (req.method === 'POST' && url.pathname === '/api/contacts') {
      const b = await readBody(req);
      const key = normalizeKey(b.key);
      const name = String(b.name || '').trim();
      const project = String(b.project || '').trim();
      if (!key) throw httpErr(400, 'invalid number (use the full international number, e.g. 15551234567; local 0xxx numbers need COUNTRY_CODE)');
      if (!name) throw httpErr(400, 'nama wajib diisi');
      const okProject = CFG.dispatch ? /^(\*|[\w-]+(\s*,\s*[\w-]+)*)$/.test(project) : /^[\w-]+$/.test(project);
      if (!okProject) throw httpErr(400, CFG.dispatch ? 'project: * (all) or project names separated by commas, e.g. project-a,project-b' : 'project may only contain letters, digits, - and _');
      const contacts = loadContacts();
      const oldKey = b.oldKey ? String(b.oldKey) : null;
      if (key !== oldKey && contacts[key]) throw httpErr(409, `nomor ${key} sudah terdaftar atas nama ${contacts[key].name}`);
      const prev = (oldKey && contacts[oldKey]) || {};
      if (oldKey && oldKey !== key) delete contacts[oldKey];
      contacts[key] = { ...prev, name, project }; // field lain (kalau ada) dipertahankan
      saveContacts(contacts);
      log(`kontak ${oldKey ? 'diubah' : 'ditambah'} dari UI: ${name} (${project})`);
      return reply(res, 200, { ok: true, key });
    }
    // Naik/turunkan prioritas kontak: { key, dir: -1 (naik) | 1 (turun) }
    if (req.method === 'POST' && url.pathname === '/api/contacts/move') {
      const b = await readBody(req);
      const entries = Object.entries(loadContacts());
      const i = entries.findIndex(([k]) => k === String(b.key));
      if (i < 0) throw httpErr(404, 'kontak tidak ada');
      const j = i + (Number(b.dir) < 0 ? -1 : 1);
      if (j >= 0 && j < entries.length) {
        [entries[i], entries[j]] = [entries[j], entries[i]];
        saveContacts(Object.fromEntries(entries));
        log(`prioritas kontak diubah dari UI: ${entries[j][1].name} ke urutan ${j + 1}`);
      }
      return reply(res, 200, { ok: true });
    }
    if (req.method === 'DELETE' && (m = url.pathname.match(/^\/api\/contacts\/(.+)$/))) {
      const key = decodeURIComponent(m[1]);
      const contacts = loadContacts();
      if (!contacts[key]) throw httpErr(404, 'kontak tidak ada');
      const { name } = contacts[key];
      delete contacts[key];
      saveContacts(contacts);
      log(`kontak dihapus dari UI: ${name}`);
      return reply(res, 200, { ok: true });
    }

    // Tandai pesan kontak project ini sudah dibaca (centang biru)
    if (req.method === 'POST' && (m = url.pathname.match(/^\/read\/([\w-]+)$/))) {
      const keys = unread[m[1]] || [];
      if (keys.length && sock) await sock.readMessages(keys);
      delete unread[m[1]];
      log(`ditandai dibaca: ${m[1]} (${keys.length} pesan)`);
      return reply(res, 200, { ok: true, read: keys.length });
    }

    // Jumlah pesan masuk project yang belum dibaca sesi (dipakai dispatch-waker: belum dibaca = belum ada sesi yang menangani)
    if (req.method === 'GET' && (m = url.pathname.match(/^\/unread\/([\w-]+)$/))) {
      return reply(res, 200, { unread: (unread[m[1]] || []).length });
    }

    // Ekor log project, untuk agen yang mau baca riwayat lewat HTTP
    if (req.method === 'GET' && (m = url.pathname.match(/^\/log\/([\w-]+)$/))) {
      const n = Math.min(500, Number(url.searchParams.get('n') || 40));
      const f = path.join(LOGS, `${m[1]}.log`);
      const lines = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trimEnd().split('\n').slice(-n) : [];
      return reply(res, 200, { lines });
    }

    // Kirim: { text } atau { image, caption } atau { document, fileName, caption }; opsional to, force
    if (req.method === 'POST' && (m = url.pathname.match(/^\/send\/([\w-]+)$/))) {
      if (!CFG.sendEnabled) throw httpErr(403, 'pengiriman dimatikan (SEND_ENABLED=0)');
      const project = m[1];
      const body = await readBody(req);
      if (CFG.dispatch && !body.to) {
        // kirim ke semua orang yang memegang project ini
        const contacts = loadContacts();
        if (!knownProject(project)) throw httpErr(400, `project "${project}" tidak ada di DISPATCH_PROJECTS`);
        const names = recipientsFor(contacts, project).map(([, c]) => c.name);
        if (!names.length) throw httpErr(404, `belum ada kontak yang memegang project "${project}"`);
        const out = [];
        for (const n of names) out.push(await enqueue(project, () => humanSend(project, resolveTarget(project, n), body)));
        return reply(res, 200, { ok: true, to: out.map(r => r.to).join(', '), sent: out.length });
      }
      const target = resolveTarget(project, body.to);
      // Kamu sudah membalas manual setelah pesan terakhir kontak -> jangan dobel, kecuali force
      if (!body.force && lastManual[target.key] && lastManual[target.key] > (lastIn[target.key] || 0)) {
        throw httpErr(409, `kamu sudah membalas ${target.contact.name} secara manual setelah pesan terakhirnya; kirim ulang dengan "force": true kalau memang perlu`);
      }
      const r = await enqueue(project, () => humanSend(project, target, body));
      return reply(res, 200, { ok: true, ...r });
    }

    throw httpErr(404, 'tidak ada');
  } catch (e) {
    reply(res, e.code && e.code >= 400 && e.code < 600 ? e.code : 500, { ok: false, error: e.message });
  }
}).listen(CFG.port, CFG.host, () => log(`HTTP di http://${CFG.host}:${CFG.port} (kirim ${CFG.sendEnabled ? 'aktif' : 'MATI'})`));

// ---------- WhatsApp ----------
let qrCount = 0;
const PAIR_PHONE = env('PAIR_PHONE', '').replace(/\D/g, ''); // isi = tautkan pakai kode 8 huruf, bukan scan QR
let pairRequested = false;
const MAX_QR = PAIR_PHONE ? 15 : 6; // QR ganti tiap ~20 dtk; kalau tidak di-scan sekian kali, berhenti (Start lagi dari UI)

async function startWA() {
  wantRun = true; saveState({ run: true });
  if (sock || status === 'connecting') return;
  clearTimeout(reconnectTimer);
  qrCount = 0;
  await start();
}

function stopWA() {
  wantRun = false; saveState({ run: false });
  clearTimeout(reconnectTimer);
  const s = sock;
  sock = null; connected = false; qrText = null; status = 'stopped';
  try { s?.end(undefined); } catch { /* sudah tertutup */ }
  log('DIHENTIKAN dari UI (pesan masuk tidak dicatat sampai Start lagi)');
}

async function logoutWA() {
  const s = sock;
  if (s && connected) { try { await s.logout(); } catch (e) { log('logout:', e.message); } }
  stopWA();
  fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  status = 'logged_out';
  log('LOGOUT dari UI — sesi dihapus, perangkat tertaut dilepas. Start untuk scan QR baru.');
}

async function start() {
  status = 'connecting';
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
  if (!wantRun) { status = 'stopped'; return; } // di-Stop selagi menyiapkan
  sock = makeWASocket({
    auth: state,
    version,
    logger: pino({ level: 'silent' }),
    browser: Browsers.windows('Desktop'),
    markOnlineOnConnect: false, // jangan tampil online terus
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
  });
  const me = sock;
  me.ev.on('creds.update', saveCreds);

  me.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (me !== sock) return; // socket lama (sudah di-Stop / diganti)
    if (qr && PAIR_PHONE && !pairRequested) {
      pairRequested = true;
      try {
        const code = await me.requestPairingCode(PAIR_PHONE);
        fs.writeFileSync(path.join(DIR, 'pair-code.txt'), code + '\n');
        log(`KODE TAUTAN ${code} — WhatsApp > Perangkat tertaut > Tautkan perangkat > Tautkan dengan nomor telepon`);
      } catch (e) { log('gagal minta kode tautan:', e.message); }
    }
    if (qr) {
      qrCount++;
      if (qrCount > MAX_QR) {
        log(`QR tidak di-scan ${MAX_QR}x, berhenti. Klik Start di UI untuk QR baru.`);
        stopWA();
        return;
      }
      qrText = qr; status = 'qr';
      await QRCode.toFile(path.join(DIR, 'qr.png'), qr, { width: 420, margin: 2 });
      fs.writeFileSync(path.join(DIR, 'qr.txt'), await QRCode.toString(qr, { type: 'utf8', margin: 2 }));
      log('QR baru — scan dari UI atau qr.png: WhatsApp > Perangkat tertaut > Tautkan perangkat');
    }
    if (connection === 'open') {
      connected = true; status = 'connected'; qrText = null; qrCount = 0;
      try { fs.unlinkSync(path.join(DIR, 'pair-code.txt')); } catch { /* tidak ada */ }
      try { fs.unlinkSync(path.join(DIR, 'qr.png')); fs.unlinkSync(path.join(DIR, 'qr.txt')); } catch { /* sudah tidak ada */ }
      log(`TERHUBUNG sebagai ${me.user?.id} (${me.user?.name || ''})`);
    }
    if (connection === 'close') {
      connected = false; sock = null;
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        fs.rmSync(AUTH_DIR, { recursive: true, force: true });
        wantRun = false; saveState({ run: false });
        status = 'logged_out'; qrText = null;
        log('LOGGED OUT — perangkat dilepas dari HP. Sesi dihapus; klik Start di UI untuk scan QR baru.');
        return;
      }
      if (code === DisconnectReason.connectionReplaced) {
        log('error: sesi diambil alih proses lain yang memakai auth yang sama — pastikan cuma satu gateway jalan.');
      }
      if (!wantRun) { status = 'stopped'; return; }
      status = 'connecting';
      const err = lastDisconnect?.error;
      log(`koneksi putus (kode ${code}${err?.message ? `: ${err.message}${err.data?.message && err.data.message !== err.message ? ` / ${err.data.message}` : ''}` : ''}), sambung ulang 5 dtk...`);
      reconnectTimer = setTimeout(() => { if (wantRun && !sock) start().catch(e => log('error:', e.message)); }, 5000);
    }
  });

  me.ev.on('messages.upsert', async ({ messages, type }) => {
    if (me !== sock) return;
    const contacts = loadContacts();
    for (const msg of messages) {
      const k = msg.key || {};
      if (!msg.message) continue;
      const jid = k.remoteJid || '';
      if (jid === 'status@broadcast' || jid.endsWith('@newsletter')) continue;
      const group = isGroup(jid);
      if (group) {
        groupSeen[jid] = Date.now();
        // dispatch tidak pernah membaca grup; gateway cuma grup yang terdaftar sebagai kontak
        if (CFG.dispatch || !contacts[jid]) continue;
        if (msg.message?.reactionMessage) continue;
      }
      // grup: cocokkan cuma ke grupnya, jangan ke pengirim (anggota bisa saja kontak pribadi terdaftar)
      const ids = group ? [jid] : [jid, k.remoteJidAlt, k.senderPn, k.participant].filter(Boolean);
      const [key, c] = findContact(contacts, ids);
      // Catat ke chat terbaru (pesan keluar: pushName = nama akun sendiri, jadi tidak dipakai)
      if (!group && (k.fromMe || type === 'notify')) {
        try { noteRecent(ids, k.fromMe ? '' : msg.pushName); } catch (e) { log('gagal catat chat terbaru:', e.message); }
      }

      // Pesan keluar dari akun ini
      if (k.fromMe) {
        if (!c || sentIds.has(k.id)) continue;          // bukan kontak terdaftar / dikirim gateway sendiri
        if (CFG.dispatch) { append('_manual.log', `[${stamp()}] Saya (manual) -> ${c.name}: ${textOf(msg.message) || mediaKind(msg.message)[0] || '[pesan lain]'}`); continue; }
        lastManual[key] = Date.now();
        lastActivity[c.project] = lastOut[c.project] = Date.now();
        delete unread[c.project];                        // kamu membalas = sudah membaca di HP
        append(`${c.project}.log`, `[${stamp()}] Saya (manual) -> ${c.name}: ${textOf(msg.message) || mediaKind(msg.message)[0] || '[pesan lain]'}`);
        continue;
      }
      if (type !== 'notify') continue;

      if (!c) {
        append('_senders.log', `[${stamp()}] ${ids.join(' / ')} — ${msg.pushName || '?'}`);
        continue;
      }
      // Simpan jid untuk membalas (utamakan nomor biasa daripada lid)
      lastJid[key] = ids.find(i => i.endsWith('@s.whatsapp.net')) || jid;
      lastIn[key] = Date.now();

      let text = textOf(msg.message);
      let project = c.project;
      if (CFG.dispatch) {
        if (msg.message?.reactionMessage) continue; // reaksi emoji tidak diteruskan
        const r = routeDispatch(key, c, msg, text);
        if (!r.project) {
          append('_unrouted.log', `[${stamp()}] ${c.name}: ${oneLine(text || mediaKind(msg.message)[0] || '[pesan lain]')} (${r.reason}${r.quiet ? ', strict' : ''})`);
          if (r.quiet) continue; // mode ketat: diam, mungkin pesan untuk bot lain
          const mine = contactProjects(c).includes('*') ? CFG.projects : contactProjects(c);
          const list = mine.length ? mine.map(x => '@' + x).join(', ') : '@project';
          const hint = t('unrouted', { reason: r.reason, example: mine.find(x => x !== '*') || 'project', list });
          const id = generateMessageIDV2(me.user?.id); sentIds.add(id);
          await me.sendMessage(lastJid[key], { text: hint }, { messageId: id }).catch(e => log('gagal kirim petunjuk:', e.message));
          continue;
        }
        project = r.project; text = r.text;
      }
      const [kind, ext] = mediaKind(msg.message);
      if (kind) {
        let saved = '';
        if (ext && (kind === 'foto' || kind === 'dokumen')) {
          try {
            const buf = await downloadMediaMessage(msg, 'buffer', {}, { logger: pino({ level: 'silent' }), reuploadRequest: me.updateMediaMessage });
            const file = path.join(MEDIA, `${project}-${Date.now()}.${ext}`);
            fs.writeFileSync(file, buf);
            saved = ` ${file}`;
          } catch (e) { saved = ` (gagal unduh: ${e.message})`; }
        }
        text = `[${kind}${saved}]${text ? ' ' + text : ''}`;
      }
      if (!text) text = '[pesan lain]';
      (unread[project] ||= []).push(k);
      if (group) {
        const who = msg.pushName || bare(k.participantAlt || k.participant) || '?';
        append(`${project}.log`, `[${stamp()}] ${c.name} / ${who}: ${text}`);
        queueEvent(project, t('groupName', { name: c.name }), `${who}: ${text}`);
        continue;
      }
      append(`${project}.log`, `[${stamp()}] ${c.name}: ${text}`);
      queueEvent(project, c.name, text);
    }
  });
}

process.on('unhandledRejection', e => log('error:', e?.message || e));
if (wantRun) start().catch(e => log('error:', e.message));
else log('WA tidak dinyalakan (terakhir di-Stop dari UI). Buka UI lalu klik Start.');
