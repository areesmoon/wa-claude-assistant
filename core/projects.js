// Daftar project = DISPATCH_PROJECTS (.env) + folder repo git di DISPATCH_PROJECTS_DIR (default /root).
// Dibaca ulang tiap 30 dtk, jadi repo baru langsung dikenal tanpa restart.
import fs from 'node:fs';
import path from 'node:path';

export function projectList(envList, dir) {
  let cache = [], at = 0;
  return () => {
    if (Date.now() - at < 30000) return cache;
    const found = new Set(envList);
    if (dir) {
      try {
        for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
          const name = d.name.toLowerCase();
          if (!d.isDirectory() || name.startsWith('.') || !/^[\w-]+$/.test(name)) continue;
          if (fs.existsSync(path.join(dir, d.name, '.git'))) found.add(name);
        }
      } catch { /* folder tidak ada */ }
    }
    cache = [...found]; at = Date.now();
    return cache;
  };
}
