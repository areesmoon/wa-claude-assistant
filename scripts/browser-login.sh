#!/usr/bin/env bash
# Optional: log in to a website ONCE in a browser on the server, so Claude (Playwright MCP with the same profile)
# can use that session without ever typing a password. Needs chromium, Xvfb, x11vnc, websockify, novnc.
#   bash scripts/browser-login.sh https://app.example.com
# From your laptop (SSH tunnel):  ssh -L 6080:127.0.0.1:6080 user@server
# Open http://localhost:6080/vnc.html -> Connect -> log in in the Chromium window.
# When done: CLOSE the Chromium window (a profile can only be used by one browser at a time).
set -uo pipefail
PROFILE="${PROFILE:-$HOME/.browser-profile}"
URL="${1:-about:blank}"
DISP=:99
BROWSER="$(command -v chromium-browser || command -v chromium)"
# Chromium refuses to run as root without --no-sandbox
EXTRA=()
[ "$(id -u)" = 0 ] && EXTRA+=(--no-sandbox)

mkdir -p "$PROFILE"
# Only a real Chromium counts: an idle Playwright MCP server also has this path in its arguments
in_use() { local p; for p in $(pgrep -f -- "--user-data-dir[= ]$PROFILE"); do case "$(readlink "/proc/$p/exe")" in *[Cc]hrom*) return 0 ;; esac; done; return 1; }
if in_use; then
  echo "Profile $PROFILE is in use by another browser (maybe a Claude session). Close it first."; exit 1
fi

Xvfb $DISP -screen 0 1366x900x24 -nolisten tcp & XV=$!
sleep 1
# VNC & noVNC listen on 127.0.0.1 only: reach them through an SSH tunnel
# (x11vnc hangs on every connection when the open-files limit is huge, so give it a normal one)
(ulimit -n 1024; exec x11vnc -display $DISP -localhost -forever -nopw -quiet) & VNC=$!
websockify --web /usr/share/novnc 127.0.0.1:6080 127.0.0.1:5900 >/dev/null 2>&1 & WS=$!
trap 'kill $WS $VNC $XV 2>/dev/null' EXIT

echo "Open on your laptop: http://localhost:6080/vnc.html  (tunnel: ssh -L 6080:127.0.0.1:6080 ...)"
echo "Log in, then close the Chromium window to finish."
DISPLAY=$DISP "$BROWSER" --user-data-dir="$PROFILE" --no-first-run --no-default-browser-check "${EXTRA[@]}" \
  --window-position=0,0 --window-size=1366,900 "$URL"
echo "Browser closed. The login is saved in $PROFILE."
