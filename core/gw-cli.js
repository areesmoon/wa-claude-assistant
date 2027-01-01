#!/usr/bin/env node
// Small CLI for agents: talk to the gateway without building JSON by hand.
//   node gw.js health
//   node gw.js read <project>                       mark the contact's messages as read (blue ticks)
//   node gw.js log <project> [n]                    tail of the chat history (default 40 lines)
//   node gw.js send <project> "text"                send one message
//   node gw.js send <project> --split "a\n\nb"      split on blank lines -> several messages in a row
//   node gw.js send <project> --stdin               text from stdin (handy for long / multi-line text)
//   node gw.js send <project> --image photo.jpg "caption"
//   node gw.js send <project> --doc file.pdf "caption"
// Send options: --to "Name" (when a project has >1 contact), --force (skip the "already answered by hand" check), --raw (keep a literal \n as is)
// Address & token come from the instance .env (HOST, PORT, GATEWAY_TOKEN) or the GATEWAY_URL env var.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseEnv } from 'util';

// Dipanggil lewat gateway/gw.js atau dispatch/gw.js (yang mengisi WA_DATA = folder data instance itu).
const DIR = path.resolve(process.env.WA_DATA || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'gateway'));
// Cuma dari .env instance, bukan process.env: PORT/HOST/token warisan instance lain bikin pesan nyasar.
let ENV = {};
try { ENV = parseEnv(fs.readFileSync(path.join(DIR, '.env'), 'utf8')); } catch { /* opsional */ }
const host = ENV.HOST && ENV.HOST !== '0.0.0.0' ? ENV.HOST : '127.0.0.1';
const BASE = process.env.GATEWAY_URL || `http://${host}:${ENV.PORT || 3917}`;
const headers = { 'content-type': 'application/json' };
if (ENV.GATEWAY_TOKEN) headers.authorization = `Bearer ${ENV.GATEWAY_TOKEN}`;

async function call(method, p, body) {
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
  if (!r.ok) { console.error(`FAILED (${r.status}): ${j.error}`); process.exit(1); }
  return j;
}

const [cmd, project, ...rest] = process.argv.slice(2);
const usage = () => { console.error(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 12).join('\n')); process.exit(2); };

if (cmd === 'health') {
  console.log(JSON.stringify(await call('GET', '/health')));
} else if (cmd === 'read' && project) {
  const j = await call('POST', `/read/${project}`);
  console.log(`marked as read: ${j.read} message(s)`);
} else if (cmd === 'log' && project) {
  const j = await call('GET', `/log/${project}?n=${Number(rest[0]) || 40}`);
  console.log(j.lines.join('\n'));
} else if (cmd === 'send' && project) {
  const opt = { to: undefined, force: false, split: false, stdin: false, raw: false, image: undefined, doc: undefined };
  const words = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--to') opt.to = rest[++i];
    else if (a === '--force') opt.force = true;
    else if (a === '--split') opt.split = true;
    else if (a === '--stdin') opt.stdin = true;
    else if (a === '--raw') opt.raw = true;
    else if (a === '--image') opt.image = path.resolve(rest[++i]);
    else if (a === '--doc') opt.doc = path.resolve(rest[++i]);
    else words.push(a);
  }
  let text = opt.stdin ? fs.readFileSync(0, 'utf8') : words.join(' ');
  // "\n" typed literally = new line, except inside a Windows path (D:\new\node_modules)
  if (!opt.raw) text = text.replace(/\b[A-Za-z]:\\[^\s"'<>|]*|\\n/g, m => (m === '\\n' ? '\n' : m));
  text = text.trim();
  const base = { to: opt.to, force: opt.force };
  if (opt.image || opt.doc) {
    const j = await call('POST', `/send/${project}`, { ...base, image: opt.image, document: opt.doc, caption: text });
    console.log(`sent to ${j.to}`);
  } else {
    const parts = opt.split ? text.split(/\n\s*\n/).map(s => s.trim()).filter(Boolean) : [text];
    if (!parts.length || !parts[0]) usage();
    for (const t of parts) {
      const j = await call('POST', `/send/${project}`, { ...base, text: t });
      console.log(`sent to ${j.to}: ${t.slice(0, 60).replace(/\n/g, ' ')}${t.length > 60 ? '…' : ''}`);    }
  }
} else usage();
