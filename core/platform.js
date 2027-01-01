// Perbedaan Linux / Windows dikumpulkan di sini. Di Windows "tmux" = psmux (menyediakan tmux.exe, tanpa WSL).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const IS_WIN = process.platform === 'win32';
const val = k => (process.env[k] || '').trim();       // dibaca saat dipakai: .env dimuat setelah import

// Env untuk sesi Claude. Penanda milik sesi Claude lain dibuang: kalau pm2/psmux pertama kali dinyalakan dari dalam
// Claude Code, sesi baru dianggap sesi anak dan transkripnya tidak disimpan ("resume session" jadi tidak jalan).
let cleanEnv = null;
const hidden = new Set();
/** Variabel yang tidak boleh diwarisi sesi Claude (setelan & token instance dispatch). */
export function hideFromSessions(keys) { for (const k of keys) hidden.add(k.toUpperCase()); cleanEnv = null; }
export function sessionEnv() {
  if (cleanEnv) return cleanEnv;
  const e = { ...process.env };
  for (const k of Object.keys(e)) if (hidden.has(k.toUpperCase())) delete e[k];
  // (yang disimpan: pengaturan yang memang dipasang user)
  if (e.CLAUDECODE || e.CLAUDE_CODE_CHILD_SESSION) for (const k of Object.keys(e))
    if (/^(CLAUDE|AI_AGENT$)/i.test(k) && !/^CLAUDE_(BIN|CONFIG_DIR|CODE_(GIT_BASH_PATH|USE_\w+|OAUTH_TOKEN|MAX_\w+))$/i.test(k)) delete e[k];
  // Auto-update npm mengganti claude.exe di tempat. Sesi yang ditutup waker di tengah update meninggalkan claude.exe
  // rusak untuk seluruh PC (terjadi 1 Jan 2027), jadi sesi dari waker tidak meng-update sendiri.
  if (IS_WIN) e.DISABLE_AUTOUPDATER = '1';
  if (IS_WIN) { // fnm/nvm: PATH milik shell bisa hilang, jadi folder node yang asli ditaruh paling depan
    const key = Object.keys(e).find(k => k.toUpperCase() === 'PATH') || 'Path';
    let dir = path.dirname(process.execPath); try { dir = path.dirname(fs.realpathSync.native(process.execPath)); } catch { /* pakai apa adanya */ }
    e[key] = [dir, e[key]].filter(Boolean).join(path.delimiter);
  }
  return (cleanEnv = e);
}

/** spawnSync dengan hasil yang selalu berisi string (program tidak ada = status null + pesan di stderr). */
export function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, ...opts });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || r.error?.message || '' };
}
export const tmuxBin = () => val('TMUX_BIN') || 'tmux';
export const pythonBin = () => val('PYTHON_BIN') || (IS_WIN ? 'python' : 'python3');
export const tmux = (...a) => run(tmuxBin(), a, { env: sessionEnv() });
/** Kutip path untuk perintah tmux/psmux. "\" di akhir dibuang (D:\ -> D:/), karena di Windows akan meloloskan tanda kutip. */
export const quotePath = p => (IS_WIN ? `"${p.replace(/\\+$/, m => (/^[A-Za-z]:\\+$/.test(p) ? '/' : ''))}"` : `'${p.replace(/'/g, "'\\''")}'`);
/** Perintah claude untuk `tmux new-session` (CLAUDE_BIN = path lengkap, diisi setup.ps1). */
export function claudeCmd(args) {
  const bin = val('CLAUDE_BIN');
  if (!bin) return ['claude', ...args].join(' ');
  return [quotePath(bin), ...args].join(' '); // psmux menjalankannya langsung: gaya PowerShell (& '...') ditolak
}

const argsCache = new Map(); // pid -> { at, out }; di Windows membaca daftar proses butuh ~1 dtk
/** Baris perintah proses pid + anak langsungnya. */
export function processArgs(pid) {
  if (!/^\d+$/.test(String(pid))) return '';
  if (!IS_WIN) return run('ps', ['-o', 'args=', '--ppid', pid, '-p', pid]).stdout;
  const hit = argsCache.get(pid);
  if (hit && Date.now() - hit.at < 600000) return hit.out;
  const r = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `Get-CimInstance Win32_Process -Filter "ProcessId=${pid} or ParentProcessId=${pid}" | ForEach-Object { $_.CommandLine }`], { timeout: 20000 });
  if (r.status === 0) { argsCache.clear(); argsCache.set(pid, { at: Date.now(), out: r.stdout }); }
  return r.stdout;
}

/** "nama:folder,..." -> { nama: folder }. Dipisah di ":" pertama saja, supaya "app:D:\kerja\app" utuh. */
export function parseProjectDirs(s) {
  return Object.fromEntries(String(s || '').split(',').map(x => { const i = x.indexOf(':'); return i < 0 ? [] : [x.slice(0, i).trim(), x.slice(i + 1).trim()]; })
    .filter(([k, v]) => k && v));
}
/** Nama project selalu huruf kecil; kembalikan folder dengan huruf besar/kecil aslinya (Proj-A untuk proj-a). */
export function realDir(dir) {
  if (IS_WIN) { try { return fs.realpathSync.native(dir); } catch { return dir; } }
  if (fs.existsSync(dir)) return dir;
  const up = path.dirname(dir), want = path.basename(dir).toLowerCase();
  try { const hit = fs.readdirSync(up).find(n => n.toLowerCase() === want); return hit ? path.join(up, hit) : dir; } catch { return dir; }
}
