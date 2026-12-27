#!/usr/bin/env bash
# (Legacy) Only for moving from the older layout where ~/wa-gateway and ~/wa-dispatch were separate repos.
# New installs: use setup.sh.
# Balik ke repo lama setelah migrate.sh: bash scripts/rollback.sh <TS>   (TS = akhiran folder .old-, mis. 20261226-2300)
# Data baru (log/chat sejak pindah) disalin balik ke folder lama dulu supaya tidak hilang.
set -euo pipefail
R="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"; H="$HOME"; TS="${1:?pakai: rollback.sh <TS>}"
pm2 delete dispatch-waker wa-dispatch wa-gateway || true
for i in gateway dispatch; do
  [ -d "$H/wa-$i.old-$TS" ] || { echo "tidak ada $H/wa-$i.old-$TS"; exit 1; }
  [ -L "$H/wa-$i" ] && rm "$H/wa-$i"
  for f in auth logs contacts.json state.json; do [ -e "$R/data/$i/$f" ] && cp -a "$R/data/$i/$f" "$H/wa-$i.old-$TS/"; done
  mv "$H/wa-$i.old-$TS" "$H/wa-$i"
done
cd "$H/wa-gateway" && pm2 start index.js --name wa-gateway --output logs/listener.out --error logs/listener.out
cd "$H/wa-dispatch" && pm2 start index.js --name wa-dispatch --output logs/listener.out --error logs/listener.out --time
cd "$H/wa-dispatch" && pm2 start waker.js --name dispatch-waker --time
pm2 save
