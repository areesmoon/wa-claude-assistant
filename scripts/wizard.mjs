#!/usr/bin/env node
// Helper for setup.sh: talks to a running instance (gateway / dispatch) over its local HTTP API.
//   node scripts/wizard.mjs status <instance>                  -> prints {status, me, hasSession}
//   node scripts/wizard.mjs link <instance> [timeoutSec]       -> shows the QR / pairing code in the terminal until linked
//   node scripts/wizard.mjs add-contact <instance> <number> <name> <project>
//   node scripts/wizard.mjs pm2-path <pm2 name>                -> path of the script behind that pm2 name (empty = not in pm2)
//   node scripts/wizard.mjs admin-password                    -> asks for the web admin password (hidden), stores a scrypt hash
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [cmd, instance, ...rest] = process.argv.slice(2);

// Hidden prompt (characters are not echoed)
function askHidden(q) {
  if (process.platform === 'win32') return askHiddenWin(q);
  return new Promise((ok, no) => { // reads /dev/tty byte by byte with echo off
    const tty = fs.openSync('/dev/tty', 'r+');
    const out = s => fs.writeSync(tty, s);
    out(q);
    execSync('stty -echo < /dev/tty');
    let buf = '';
    const b = Buffer.alloc(1);
    try {
      while (true) {
        const n = fs.readSync(tty, b, 0, 1, null);
        if (!n) break;
        const c = b.toString();
        if (c === '\n' || c === '\r') break;
        if (c === '\u0003') throw new Error('cancelled');
        if (c === '\u007f') buf = buf.slice(0, -1); else buf += c;
      }
    } catch (e) { execSync('stty echo < /dev/tty'); out('\n'); fs.closeSync(tty); return no(e); }
    execSync('stty echo < /dev/tty'); out('\n'); fs.closeSync(tty);
    ok(buf);
  });
}

// Windows: tidak ada /dev/tty + stty, jadi lewat mode raw terminal
function askHiddenWin(q) {
  return new Promise((ok, no) => {
    const i = process.stdin;
    if (!i.isTTY) return no(new Error('run this in a terminal'));
    process.stdout.write(q); i.setRawMode(true); i.setEncoding('utf8'); i.resume();
    let buf = '';
    const end = (f, v) => { i.off('data', on); i.setRawMode(false); i.pause(); process.stdout.write('\n'); f(v); };
    const on = s => {
      for (const c of s) {
        if (c === '\r' || c === '\n') return end(ok, buf);
        if (c === '\u0003') return end(no, new Error('cancelled'));
        if (c === '\b' || c === '\u007f') buf = buf.slice(0, -1); else buf += c;
      }
    };
    i.on('data', on);
  });
}

if (cmd === 'admin-password') {
  try {
    const a = await askHidden('New web admin password (min. 12 characters): ');
    if (a.length < 12) { console.error('Too short: use at least 12 characters.'); process.exit(1); }
    const b = await askHidden('Type it again: ');
    if (a !== b) { console.error('The two passwords are different. Nothing changed.'); process.exit(1); }
    const salt = crypto.randomBytes(16);
    const hash = `scrypt$${salt.toString('hex')}$${crypto.scryptSync(a, salt, 64).toString('hex')}`;
    const dir = path.join(ROOT, 'data', 'admin'); fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, '.env');
    let txt = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    txt = /^ADMIN_PASSWORD_HASH=.*$/m.test(txt) ? txt.replace(/^ADMIN_PASSWORD_HASH=.*$/m, `ADMIN_PASSWORD_HASH=${hash}`) : txt + (txt && !txt.endsWith('\n') ? '\n' : '') + `ADMIN_PASSWORD_HASH=${hash}\n`;
    fs.writeFileSync(f, txt, { mode: 0o600 }); fs.chmodSync(f, 0o600);
    console.log('Saved to data/admin/.env (hash only). Apply it with: pm2 restart wa-admin');
    process.exit(0);
  } catch (e) { console.error(e.message); process.exit(1); }
}
if (cmd === 'pm2-path' && instance) { // setup.ps1: milik program mana nama pm2 ini?
  const out = execSync('pm2 jlist', { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 });
  const at = out.search(/\[(\{|\]\s*$)/);
  const p = (at < 0 ? [] : JSON.parse(out.slice(at))).find(x => x.name === instance);
  if (p) console.log(p.pm2_env?.pm_exec_path || 'unknown');
  process.exit(0);
}
if (!cmd || !instance) { console.error('usage: wizard.mjs status|link|add-contact <instance> ... | admin-password'); process.exit(2); }
const DATA = path.join(ROOT, 'data', instance);
try { process.loadEnvFile(path.join(DATA, '.env')); } catch { /* defaults */ }
const BASE = `http://127.0.0.1:${process.env.PORT || (instance === 'dispatch' ? 3921 : 3917)}`;
const headers = { 'content-type': 'application/json', ...(process.env.GATEWAY_TOKEN ? { authorization: `Bearer ${process.env.GATEWAY_TOKEN}` } : {}) };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function api(method, p, body) {
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
async function waitUp(sec = 30) {
  for (let i = 0; i < sec; i++) { try { return await api('GET', '/api/status'); } catch { await sleep(1000); } }
  throw new Error(`${instance} is not answering on ${BASE} (check: pm2 logs wa-${instance})`);
}

try {
  if (cmd === 'status') {
    const s = await waitUp();
    console.log(JSON.stringify({ status: s.status, me: s.me?.id || null, hasSession: s.hasSession }));
  } else if (cmd === 'link') {
    const end = Date.now() + Number(rest[0] || 300) * 1000;
    let s = await waitUp();
    if (s.status === 'connected') { console.log(`Already linked as ${s.me?.id.split(':')[0]}`); process.exit(0); }
    if (s.status === 'stopped' || s.status === 'logged_out') await api('POST', '/api/start');
    let shown = '';
    while (Date.now() < end) {
      await sleep(1500);
      s = await api('GET', '/api/status');
      if (s.status === 'connected') { console.log(`\nLinked as ${s.me?.id.split(':')[0].split('@')[0]} (${s.me?.name || ''})`); process.exit(0); }
      if (s.status === 'stopped' || s.status === 'logged_out') { await api('POST', '/api/start'); continue; } // QR expired: new one
      const code = fs.existsSync(path.join(DATA, 'pair-code.txt')) ? fs.readFileSync(path.join(DATA, 'pair-code.txt'), 'utf8').trim() : '';
      const qr = !code && fs.existsSync(path.join(DATA, 'qr.txt')) ? fs.readFileSync(path.join(DATA, 'qr.txt'), 'utf8') : '';
      const screen = code ? `Pairing code: ${code}\nOn the phone: WhatsApp > Linked devices > Link a device > Link with phone number instead, then type the code.`
        : qr ? `${qr}\nOn the phone: WhatsApp > Settings > Linked devices > Link a device, then scan this code (it changes every ~20 s).`
        : '';
      if (screen && screen !== shown) { process.stdout.write('\x1b[2J\x1b[H' + screen + '\nWaiting for the link... (Ctrl+C to stop)\n'); shown = screen; }
    }
    console.error('Timed out waiting for the link. Run the step again.'); process.exit(1);
  } else if (cmd === 'add-contact') {
    const [number, name, project] = rest;
    await waitUp();
    const body = { key: number, name, project };
    const j = await api('POST', '/api/contacts', body).catch(e => { // already registered (setup run again): update it
      const key = e.message.match(/^nomor (\S+) sudah terdaftar/)?.[1];
      if (!key) throw e;
      return api('POST', '/api/contacts', { ...body, oldKey: key });
    });
    console.log(`Saved contact ${name} (${j.key}) -> ${project}`);
  } else { console.error(`unknown command ${cmd}`); process.exit(2); }
} catch (e) { console.error('Error:', e.message); process.exit(1); }
