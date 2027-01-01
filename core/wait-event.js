#!/usr/bin/env node
// Versi Node dari wait-event.sh, dipakai di Windows (di sana tiap `wc`/`cat` = proses baru yang mahal).
// Perilakunya harus sama: cetak event baru lalu keluar 0; gateway logout / error -> keluar 1.
import fs from 'node:fs';
import path from 'node:path';

const P = process.argv[2];
if (!process.env.WA_DATA || !P) { console.error('usage: wait-event.sh <project> (via dispatch/ or gateway/)'); process.exit(2); }
const LOGS = path.join(process.env.WA_DATA, 'logs');
const EV = path.join(LOGS, `${P}.events`), CUR = path.join(LOGS, `${P}.cursor`);
const OUT = process.env.GW_OUT ? path.resolve(process.env.WA_DATA, process.env.GW_OUT) : path.join(LOGS, 'listener.out');
fs.mkdirSync(LOGS, { recursive: true });
for (const f of [EV, OUT]) fs.closeSync(fs.openSync(f, 'a'));

// Hanya baris yang sudah lengkap (diakhiri \n), sama seperti `wc -l`. Dibaca ulang cuma kalau ukurannya berubah.
const seen = {};
function lines(f) {
  const { size, mtimeMs } = fs.statSync(f);
  if (seen[f]?.size !== size || seen[f].mtimeMs !== mtimeMs) seen[f] = { size, mtimeMs, l: fs.readFileSync(f, 'utf8').split('\n').slice(0, -1) };
  return seen[f].l;
}
let ev0 = parseInt(fs.existsSync(CUR) ? fs.readFileSync(CUR, 'utf8') : '', 10);
if (Number.isNaN(ev0)) { ev0 = lines(EV).length; fs.writeFileSync(CUR, `${ev0}\n`); }
let out0 = lines(OUT).length;
const poll = Number(process.env.WAIT_POLL_SEC || 1) * 1000;
while (true) {
  const ev = lines(EV);
  if (ev.length < ev0) ev0 = ev.length;              // file events dipotong/dirotasi
  if (ev.length > ev0) { fs.writeFileSync(CUR, `${ev.length}\n`); console.log(ev.slice(ev0).join('\n')); break; }
  const out = lines(OUT);
  if (out.length > out0) {
    const bad = out.slice(out0).filter(l => /LOGGED OUT|error:/.test(l));
    if (bad.length) { console.log(`GATEWAY: ${bad.join('\n')}`); process.exitCode = 1; break; }
  }
  out0 = out.length;
  await new Promise(r => setTimeout(r, poll));
}
