#!/usr/bin/env bash
# Tunggu pesan masuk instance gateway untuk satu project: bash ~/wa-gateway/wait-event.sh <project> (isi: core/wait-event.sh)
D="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
export WA_DATA="${WA_DATA:-$(readlink -f "$D/../data/gateway")}" WAIT_POLL_SEC="${WAIT_POLL_SEC:-2}"
exec bash "$D/../core/wait-event.sh" "$@"
