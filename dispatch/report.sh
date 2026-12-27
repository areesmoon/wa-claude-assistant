#!/usr/bin/env bash
# Report from a Claude session to the people who hold that project (contacts of the assistant / dispatch instance).
#   bash ~/wa-dispatch/report.sh <project> "text"
#   printf '%s' "long text" | bash ~/wa-dispatch/report.sh <project>
#   bash ~/wa-dispatch/report.sh <project> --image photo.png "caption"     (or --doc file.pdf "caption")
# The gateway adds "@<project>" as the first line. Failure = exit != 0, also logged to data/dispatch/logs/report-failed.log.
D="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
P="${1:?usage: report.sh <project> \"text\"}"; shift
if [ "${1:-}" = "--image" ] || [ "${1:-}" = "--doc" ]; then
  node "$D/gw.js" send "$P" "$@" >/dev/null; rc=$?
elif [ $# -gt 0 ]; then
  printf '%s' "$*" | node "$D/gw.js" send "$P" --stdin >/dev/null; rc=$?
else
  node "$D/gw.js" send "$P" --stdin >/dev/null; rc=$?
fi
[ $rc -ne 0 ] && echo "[$(date '+%F %T')] FAILED (rc=$rc) [$P]: $*" >> "$D/../data/dispatch/logs/report-failed.log"
exit $rc
