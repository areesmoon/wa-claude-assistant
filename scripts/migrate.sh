#!/usr/bin/env bash
# (Legacy) Only for moving from the older layout where ~/wa-gateway and ~/wa-dispatch were separate repos.
# New installs: use setup.sh.
# Pindah dari ~/wa-gateway + ~/wa-dispatch (repo lama) ke repo ini. Jalankan malam, saat sepi chat klien.
#   bash scripts/migrate.sh            uji coba: cuma menampilkan langkah
#   bash scripts/migrate.sh --execute  jalankan
# Yang dilakukan: stop pm2 lama -> SALIN data (auth, logs, .env, contacts.json, state.json) ke data/<instance> ->
# folder lama diganti nama *.old-<tanggal> -> ~/wa-gateway & ~/wa-dispatch jadi symlink ke gateway/ & dispatch/ di repo ini
# (semua perintah lama ~/wa-*/gw.js, lapor.sh, wait-event.sh, logs/media tetap jalan) -> pm2 start ecosystem -> cek /health.
# Sesi WA (auth) disalin apa adanya, tidak perlu scan ulang. Balik ke lama: bash scripts/rollback.sh
set -euo pipefail
R="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"; H="$HOME"; TS=$(date +%Y%m%d-%H%M)
RUN=0; [ "${1:-}" = "--execute" ] && RUN=1
do_() { echo "+ $*"; [ $RUN = 1 ] && eval "$@" || true; }
for i in gateway dispatch; do
  [ -L "$H/wa-$i" ] && { echo "$H/wa-$i sudah symlink (sudah pindah?)"; exit 1; }
  [ -d "$H/wa-$i/auth" ] || { echo "$H/wa-$i/auth tidak ada"; exit 1; }
  [ -e "$R/data/$i/auth" ] && { echo "$R/data/$i sudah berisi auth, hapus dulu kalau mau ulang"; exit 1; }
done
[ -d "$R/node_modules" ] || do_ "cd '$R' && npm ci --omit=dev"
do_ "pm2 stop dispatch-waker wa-dispatch wa-gateway"
for i in gateway dispatch; do
  do_ "mkdir -p '$R/data/$i'"
  for f in auth logs .env contacts.json state.json; do
    [ -e "$H/wa-$i/$f" ] && do_ "cp -a '$H/wa-$i/$f' '$R/data/$i/'"
  done
done
do_ "pm2 delete dispatch-waker wa-dispatch wa-gateway"
for i in gateway dispatch; do
  do_ "mv '$H/wa-$i' '$H/wa-$i.old-$TS'"
  do_ "ln -s '$R/$i' '$H/wa-$i'"
done
do_ "cd '$R' && pm2 start ecosystem.config.cjs && pm2 save"
if [ $RUN = 1 ]; then
  sleep 15
  for i in gateway:3917 dispatch:3921; do
    n=${i%%:*}; echo "== $n"; node "$R/$n/gw.js" health || echo "!! $n belum sehat, cek data/$n/logs/listener.out"
  done
  tail -5 "$R/data/dispatch/logs/waker.out" 2>/dev/null || true
  echo "Folder lama: $H/wa-gateway.old-$TS, $H/wa-dispatch.old-$TS (hapus setelah beberapa hari aman)"
fi
