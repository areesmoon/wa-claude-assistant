#!/usr/bin/env bash
# Tunggu sampai ada event (rombongan pesan masuk) baru untuk satu project, cetak barisnya, lalu keluar.
# Dipakai sebagai perintah background sesi agen (Claude Code): keluarnya perintah = agen bangun.
#   bash wait-event.sh project-a
# Juga keluar kalau gateway logout / error, supaya kabar buruk ikut membangunkan.
# Log gateway dibaca dari logs/listener.out (arahkan output gateway ke sana, atau set GW_OUT).
case "${OSTYPE:-}" in msys*|cygwin*) exec node "$(dirname "$0")/wait-event.js" "$@" ;; esac   # Windows (Git Bash)
cd "${WA_DATA:?WA_DATA belum diisi (panggil lewat gateway/ atau dispatch/wait-event.sh)}"
P="${1:?nama project}"
EV="logs/$P.events"; OUT="${GW_OUT:-logs/listener.out}"
mkdir -p logs
touch "$EV" "$OUT"
# Posisi terakhir yang sudah diantar disimpan di logs/<project>.cursor, jadi perintah yang masuk
# di sela penunggu selesai dan dijalankan lagi tetap terantar (25 Des 2026).
CUR="logs/$P.cursor"
if [ -s "$CUR" ]; then ev0=$(cat "$CUR"); else ev0=$(wc -l < "$EV"); echo "$ev0" > "$CUR"; fi
out0=$(wc -l < "$OUT")
while true; do
  ev1=$(wc -l < "$EV")
  [ "$ev1" -lt "$ev0" ] && ev0=$ev1       # file events dipotong/dirotasi
  if [ "$ev1" -gt "$ev0" ]; then tail -n +"$((ev0 + 1))" "$EV" | head -n "$((ev1 - ev0))"; echo "$ev1" > "$CUR"; exit 0; fi
  out1=$(wc -l < "$OUT")
  if [ "$out1" -gt "$out0" ]; then
    bad=$(tail -n +"$((out0 + 1))" "$OUT" | grep -E "LOGGED OUT|error:")
    if [ -n "$bad" ]; then echo "GATEWAY: $bad"; exit 1; fi
    out0=$out1
  fi
  sleep "${WAIT_POLL_SEC:-1}"
done
