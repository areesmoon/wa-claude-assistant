#!/usr/bin/env bash
# Lapor dari sesi Claude ke orang-orang yang memegang project itu (contacts.json instance dispatch).
#   bash ~/wa-dispatch/lapor.sh <project> "teks"
#   printf '%s' "teks panjang" | bash ~/wa-dispatch/lapor.sh <project>
#   bash ~/wa-dispatch/lapor.sh <project> --image foto.png "caption"
# Baris pertama "@<project>" ditambahkan gateway. Gagal = exit != 0 + dicatat di logs/lapor-gagal.log.
D="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
P="${1:?pakai: lapor.sh <project> \"teks\"}"; shift
if [ "$1" = "--image" ] || [ "$1" = "--doc" ]; then
  node "$D/gw.js" send "$P" "$@" >/dev/null; rc=$?
elif [ $# -gt 0 ]; then
  printf '%s' "$*" | node "$D/gw.js" send "$P" --stdin >/dev/null; rc=$?
else
  node "$D/gw.js" send "$P" --stdin >/dev/null; rc=$?
fi
[ $rc -ne 0 ] && echo "[$(date '+%F %T')] GAGAL (rc=$rc) [$P]: $*" >> "$D/../data/dispatch/logs/lapor-gagal.log"
exit $rc
