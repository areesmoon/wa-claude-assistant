#!/usr/bin/env bash
# Tunggu pesan masuk instance dispatch untuk satu project: bash ~/wa-dispatch/wait-event.sh <project> (isi: core/wait-event.sh)
D="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
export WA_DATA="${WA_DATA:-$(readlink -f "$D/../data/dispatch")}" WAIT_POLL_SEC="${WAIT_POLL_SEC:-1}"
exec bash "$D/../core/wait-event.sh" "$@"
