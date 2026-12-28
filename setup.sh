#!/usr/bin/env bash
# wa-claude-assistant setup wizard. Safe to run again: finished steps are detected and can be skipped.
#   bash setup.sh            full wizard
#   bash setup.sh doctor     only check what is installed / running
set -uo pipefail

R="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
cd "$R"

# ---------- helpers ----------
if [ -t 1 ]; then B=$'\e[1m'; G=$'\e[32m'; Y=$'\e[33m'; RD=$'\e[31m'; D=$'\e[2m'; N=$'\e[0m'; else B= G= Y= RD= D= N=; fi
STEP=0
step() { STEP=$((STEP + 1)); printf '\n%s== Step %d: %s ==%s\n' "$B" "$STEP" "$1" "$N"; }
ok()   { printf '  %s✓%s %s\n' "$G" "$N" "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$N" "$*"; }
err()  { printf '  %s✗%s %s\n' "$RD" "$N" "$*"; }
info() { printf '  %s\n' "$*"; }
has()  { command -v "$1" >/dev/null 2>&1; }
# ask "Question" default -> $REPLY
ask() { local q="$1" d="${2:-}"; read -r -p "  $q${d:+ [$d]}: " REPLY </dev/tty; REPLY="${REPLY:-$d}"; }
# confirm "Question" y|n -> exit code
confirm() { local d="${2:-y}" p; [ "$d" = y ] && p="Y/n" || p="y/N"; read -r -p "  $1 [$p]: " REPLY </dev/tty; REPLY="${REPLY:-$d}"; [[ "$REPLY" =~ ^[YyJj] ]]; }
pause() { read -r -p "  Press Enter to continue..." _ </dev/tty; }
SUDO=""; [ "$(id -u)" -ne 0 ] && has sudo && SUDO="sudo"
# set KEY=value in an env file (replace the line or append)
set_kv() {
  local f="$1" k="$2" v="$3"
  if grep -qE "^#? ?$k=" "$f"; then
    local esc; esc=$(printf '%s' "$v" | sed 's/[&|\\]/\\&/g')
    sed -i -E "0,/^#? ?$k=.*/s||$k=$esc|" "$f"
  else printf '%s=%s\n' "$k" "$v" >> "$f"; fi
}
get_kv() { [ -f "$1" ] && grep -E "^$2=" "$1" | tail -1 | cut -d= -f2-; }
node_ok() { has node && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>20||(a===20&&b>=12)?0:1)'; }
PM=""; for m in apt-get dnf yum pacman zypper brew; do has $m && { PM=$m; break; }; done
pkg_install() {
  case "$PM" in
    apt-get) $SUDO apt-get update -qq && $SUDO apt-get install -y "$@" ;;
    dnf|yum) $SUDO "$PM" install -y "$@" ;;
    pacman)  $SUDO pacman -Sy --noconfirm "$@" ;;
    zypper)  $SUDO zypper install -y "$@" ;;
    brew)    brew install "$@" ;;
    *) err "No known package manager. Install manually: $*"; return 1 ;;
  esac
}

# ---------- doctor ----------
doctor() {
  printf '%sChecking tools%s\n' "$B" "$N"
  has git && ok "git $(git --version | awk '{print $3}')" || err "git missing"
  has tmux && ok "tmux $(tmux -V | awk '{print $2}')" || err "tmux missing"
  node_ok && ok "node $(node -v)" || err "node >= 20.12 missing ($(has node && node -v || echo none))"
  has pm2 && ok "pm2 $(pm2 -v 2>/dev/null)" || err "pm2 missing"
  has python3 && ok "python3" || err "python3 missing"
  python3 -c 'import PIL' 2>/dev/null && ok "python3 Pillow (tmux screenshots)" || warn "python3 Pillow missing (screenshots of the tmux screen are skipped)"
  has claude && ok "claude $(claude --version 2>/dev/null | head -1)" || err "Claude Code missing"
  [ -d node_modules ] && ok "npm packages installed" || err "npm packages missing (npm ci)"
  printf '%sChecking services%s\n' "$B" "$N"
  for i in dispatch gateway; do
    if [ -f "data/$i/.env" ]; then
      local s; s=$(node scripts/wizard.mjs status "$i" 2>/dev/null) && ok "$i: $s" || warn "$i: configured but not answering (pm2 logs wa-$i)"
    else info "$i: not configured"; fi
  done
  has pm2 && pm2 describe dispatch-waker >/dev/null 2>&1 && ok "waker running in pm2" || warn "waker (dispatch-waker) not running"
  if has pm2 && pm2 describe wa-admin >/dev/null 2>&1; then
    [ -n "$(get_kv data/admin/.env ADMIN_PASSWORD_HASH)" ] && ok "web admin running, password set" || warn "web admin running WITHOUT a password (node scripts/wizard.mjs admin-password)"
  else info "web admin: not used"; fi
  for l in wa-dispatch wa-gateway; do [ -e "$HOME/$l" ] && ok "~/$l -> $(readlink -f "$HOME/$l")" || warn "~/$l missing"; done
  grep -q 'wa-claude-assistant:start\|wa-dispatch/report.sh\|wa-dispatch/lapor.sh' "$HOME/.claude/CLAUDE.md" 2>/dev/null && ok "~/.claude/CLAUDE.md has the WhatsApp instructions" || warn "~/.claude/CLAUDE.md has no WhatsApp instructions"
}
if [ "${1:-}" = "doctor" ]; then doctor; exit 0; fi

cat <<EOF
${B}wa-claude-assistant setup${N}
Control your Claude Code sessions from WhatsApp: an assistant number for you, and (optional) your work
number so sessions can answer clients for you. This wizard installs what is missing, writes the config,
links the numbers and starts everything with pm2. Press Enter to accept the value in [brackets].
${D}Note: WhatsApp access uses Baileys, an unofficial library. Use numbers you can afford to lose; there is a send
limit per hour, but spam can still get a number banned.${N}
EOF

# ---------- 1. tools ----------
step "Tools (git, tmux, Node.js, pm2, Python, Claude Code)"
[ "$(uname -s)" = Linux ] || warn "Made for Linux servers (tmux + pm2). Other systems may need manual steps."
MISSING=()
has git || MISSING+=(git)
has tmux || MISSING+=(tmux)
has python3 || MISSING+=(python3)
has curl || MISSING+=(curl)
if [ ${#MISSING[@]} -gt 0 ]; then
  warn "missing: ${MISSING[*]}"
  if confirm "Install them with $PM?" y; then pkg_install "${MISSING[@]}" || { err "install failed"; exit 1; }; fi
fi
if ! node_ok; then
  warn "Node.js >= 20.12 is needed (found: $(has node && node -v || echo none))"
  if confirm "Install Node.js 20?" y; then
    case "$PM" in
      apt-get) curl -fsSL https://deb.nodesource.com/setup_20.x | $SUDO -E bash - && $SUDO apt-get install -y nodejs ;;
      dnf|yum) $SUDO "$PM" module reset -y nodejs >/dev/null 2>&1; $SUDO "$PM" module install -y nodejs:20 || pkg_install nodejs ;;
      *) pkg_install nodejs npm ;;
    esac
  fi
  node_ok || { err "Install Node.js >= 20.12 (https://nodejs.org) and run setup.sh again."; exit 1; }
fi
ok "node $(node -v)"
if ! has pm2; then $SUDO npm install -g pm2 || { err "npm install -g pm2 failed"; exit 1; }; fi
ok "pm2 $(pm2 -v 2>/dev/null)"
if ! python3 -c 'import PIL' 2>/dev/null; then
  if confirm "Install Pillow (lets the waker send screenshots of a session's screen)?" y; then
    case "$PM" in apt-get) pkg_install python3-pil ;; dnf|yum) pkg_install python3-pillow ;; *) python3 -m pip install --user pillow ;; esac \
      || python3 -m pip install --user pillow || warn "Pillow not installed, screenshots are skipped"
  fi
fi
if ! has claude; then
  if confirm "Install Claude Code (npm install -g @anthropic-ai/claude-code)?" y; then $SUDO npm install -g @anthropic-ai/claude-code || err "install failed"; fi
fi
has claude && ok "claude $(claude --version 2>/dev/null | head -1)" || { err "Claude Code is required: https://docs.claude.com/en/docs/claude-code"; exit 1; }
[ -d node_modules ] || npm ci --omit=dev || { err "npm ci failed"; exit 1; }
ok "npm packages"

# ---------- 2. projects folder ----------
step "Projects folder"
info "Every git repo directly inside this folder becomes a project you can address in chat as @<folder-name>."
info "Examples: $HOME, /home/me/projects, /root/projects. New repos are picked up without a restart."
mkdir -p data/dispatch data/gateway
DE=data/dispatch/.env GE=data/gateway/.env
[ -f "$DE" ] || cp dispatch/.env.example "$DE"
[ -f "$GE" ] || cp gateway/.env.example "$GE"
cur=$(get_kv "$DE" PROJECTS_DIR); [ -n "$cur" ] || { [ -d "$HOME/projects" ] && cur="$HOME/projects" || cur="$HOME"; }
while true; do
  ask "Projects folder" "$cur"; PD="${REPLY/#\~/$HOME}"
  if [ -d "$PD" ]; then break; fi
  confirm "$PD does not exist. Create it?" y && mkdir -p "$PD" && break
done
PD="$(cd "$PD" && pwd)"
set_kv "$DE" PROJECTS_DIR "$PD"
FOUND=(); for d in "$PD"/*/; do [ -d "$d/.git" ] && FOUND+=("$(basename "$d" | tr 'A-Z' 'a-z')"); done
if [ ${#FOUND[@]} -gt 0 ]; then ok "projects found: ${FOUND[*]}"; else warn "no git repos in $PD yet (clone your projects there later)"; fi

# ---------- 3. language, time zone, country code ----------
step "Language, time zone, phone numbers"
ask "Language of the assistant's messages: en (English) or id (Indonesian)" "$(get_kv "$DE" ASSISTANT_LANG || true)"; L="${REPLY:-en}"
[[ "$L" =~ ^id ]] && L=id || L=en
tz=$(get_kv "$DE" TIMEZONE); [ -n "$tz" ] || tz=$(timedatectl show -p Timezone --value 2>/dev/null || cat /etc/timezone 2>/dev/null || echo UTC)
ask "Time zone for logs (IANA name, e.g. Asia/Jakarta, Europe/London)" "$tz"; TZV="$REPLY"
info "Country code: lets you type local numbers (0812...) instead of full international ones (62812...)."
ask "Country calling code without + (e.g. 62, 1, 44; empty = always type the full number)" "$(get_kv "$DE" COUNTRY_CODE || true)"; CC="${REPLY//[^0-9]/}"
for f in "$DE" "$GE"; do set_kv "$f" ASSISTANT_LANG "$L"; set_kv "$f" TIMEZONE "$TZV"; set_kv "$f" COUNTRY_CODE "$CC"; done
ok "language $L, time zone $TZV, country code ${CC:-none}"

# ---------- 4. Claude Code ----------
step "Claude Code"
info "Sessions run as plain 'claude' inside tmux (one tmux session per project, named like the folder)."
if confirm "Is Claude Code already logged in on this machine (running 'claude' opens a prompt, no login screen)?" n; then ok "logged in"
else
  info "Open another terminal on this server, run: claude"
  info "log in, answer its first questions, exit with /exit, then come back here."
  pause
fi
info "Permission mode for sessions the waker starts:"
info "  default     = Claude asks before edits/commands (the dialogs are forwarded to your WhatsApp)"
info "  acceptEdits = file edits allowed, commands still asked"
info "  auto        = Claude decides what is safe (needs a plan that supports it)"
ask "Permission mode" "$(get_kv "$DE" WAKER_PERMISSION_MODE || echo default)"; set_kv "$DE" WAKER_PERMISSION_MODE "${REPLY:-default}"
ok "permission mode ${REPLY:-default}"

# ---------- 5. links + start ----------
step "Start the assistant (pm2)"
for i in dispatch gateway; do
  l="$HOME/wa-$i"
  if [ -L "$l" ] && [ "$(readlink -f "$l")" = "$R/$i" ]; then ok "~/wa-$i -> $R/$i"
  elif [ -e "$l" ]; then warn "~/wa-$i exists and is not a link to this repo; left untouched (sessions use ~/wa-$i, fix it by hand)"
  else ln -s "$R/$i" "$l" && ok "~/wa-$i -> $R/$i"; fi
done
if pm2 describe wa-dispatch >/dev/null 2>&1; then pm2 restart wa-dispatch dispatch-waker --update-env >/dev/null && ok "restarted wa-dispatch + dispatch-waker"
else pm2 start ecosystem.config.cjs --only wa-dispatch,dispatch-waker >/dev/null && ok "started wa-dispatch + dispatch-waker"; fi

# ---------- 6. assistant number ----------
step "Assistant number (dispatch)"
info "This WhatsApp number is the assistant: you chat with it to command sessions, it sends you their reports."
info "Use a separate number (a second SIM / WhatsApp Business on another number). Not your personal number."
link_number() { # instance
  local i="$1" f="data/$1/.env" st
  st=$(node scripts/wizard.mjs status "$i") || { err "wa-$i is not running: pm2 logs wa-$i"; return 1; }
  if [[ "$st" == *'"status":"connected"'* ]]; then ok "already linked: $st"; confirm "Keep this link?" y && return 0; fi
  info "Link by: 1) scanning a QR shown here  2) an 8-letter code typed on the phone (no camera needed)"
  ask "Choose 1 or 2" 1
  if [ "$REPLY" = 2 ]; then
    ask "The phone number being linked (international, digits only, e.g. 15551234567)" "$(get_kv "$f" PAIR_PHONE || true)"
    set_kv "$f" PAIR_PHONE "${REPLY//[^0-9]/}"
  else sed -i -E 's/^PAIR_PHONE=/# PAIR_PHONE=/' "$f"; fi
  pm2 restart "wa-$i" --update-env >/dev/null; sleep 3
  node scripts/wizard.mjs link "$i" 300
}
link_number dispatch || { err "Not linked. Run setup.sh again to retry."; exit 1; }

step "Your own number (the one you command from)"
info "Messages to the assistant are only accepted from registered contacts. Add your personal number with"
info "project * (all projects). You can add teammates later in the web UI with only some projects."
while true; do
  ask "Your personal WhatsApp number"; [ -n "$REPLY" ] || continue; OWN="$REPLY"
  ask "Your name" "Owner"; node scripts/wizard.mjs add-contact dispatch "$OWN" "$REPLY" '*' && break
done

# ---------- 7. work number ----------
step "Work number for clients (gateway, optional)"
info "Link the number you use with clients so a project's session can read and answer them for you"
info "(with human-like typing delays; you can still reply from your phone, the gateway then holds back)."
if confirm "Set up the work number now?" n; then
  if pm2 describe wa-gateway >/dev/null 2>&1; then pm2 restart wa-gateway --update-env >/dev/null; else pm2 start ecosystem.config.cjs --only wa-gateway >/dev/null; fi
  if link_number gateway; then
    info "Add client contacts: each client is tied to one project; chats from unknown numbers are ignored."
    while confirm "Add a client contact?" y; do
      ask "Client number"; num="$REPLY"; ask "Client name"; nm="$REPLY"
      ask "Project (folder name${FOUND:+, e.g. ${FOUND[0]}})"; pj="$REPLY"
      [ -n "$num" ] && [ -n "$nm" ] && [ -n "$pj" ] && node scripts/wizard.mjs add-contact gateway "$num" "$nm" "$pj"
    done
  fi
else info "Skipped. Run setup.sh again any time to add it."; fi

# ---------- 8. global CLAUDE.md ----------
step "Teach Claude Code how to use WhatsApp (~/.claude/CLAUDE.md)"
CM="$HOME/.claude/CLAUDE.md"; mkdir -p "$HOME/.claude"; touch "$CM"
if grep -q 'wa-claude-assistant:start' "$CM"; then
  if confirm "The WhatsApp block is already there. Replace it with the current template?" n; then
    awk '/wa-claude-assistant:start/{skip=1} !skip{print} /wa-claude-assistant:end/{skip=0}' "$CM" > "$CM.tmp" && mv "$CM.tmp" "$CM"
    { printf '\n'; cat templates/claude-global.md; } >> "$CM"; ok "replaced"
  else ok "kept"; fi
elif grep -qE 'wa-dispatch/(report|lapor).sh' "$CM"; then ok "your CLAUDE.md already describes wa-dispatch; left untouched"
else { printf '\n'; cat templates/claude-global.md; } >> "$CM"; ok "added the WhatsApp block to $CM"; fi
[ "$L" = id ] && info "Tip: add a line to $CM like 'Answer the owner in Indonesian' so reports come in your language."

# ---------- 9. web admin ----------
step "Web admin (optional: open the UIs from your phone or browser without SSH)"
info "One password-protected page in front of the dispatch/gateway UIs, on 127.0.0.1:$(get_kv data/admin/.env ADMIN_PORT || echo 3900)."
info "To reach it from outside, put it behind Cloudflare Tunnel, Tailscale or a reverse proxy with HTTPS (see README)."
if confirm "Set up the web admin?" n; then
  if [ -n "$(get_kv data/admin/.env ADMIN_PASSWORD_HASH)" ] && ! confirm "A password is already set. Change it?" n; then ok "password kept"
  else node scripts/wizard.mjs admin-password || warn "password not changed"; fi
  if pm2 describe wa-admin >/dev/null 2>&1; then pm2 restart wa-admin >/dev/null && ok "restarted wa-admin"
  else pm2 start ecosystem.config.cjs --only wa-admin >/dev/null && ok "started wa-admin"; fi
fi

# ---------- 10. boot ----------
step "Start on boot"
pm2 save >/dev/null && ok "pm2 process list saved"
if confirm "Make pm2 start on boot (pm2 startup, needs root/sudo)?" y; then
  $SUDO env PATH="$PATH" "$(command -v pm2)" startup systemd -u "$USER" --hp "$HOME" | tail -2
fi

# ---------- 11. test ----------
step "Test"
if bash dispatch/report.sh "$(get_kv "$DE" SERVER_PROJECT || echo claude)" "Setup finished. Try: @claude hello (a Claude session starts in tmux and answers here)."; then
  ok "test message sent to your WhatsApp"
else warn "could not send the test message (pm2 logs wa-dispatch)"; fi

cat <<EOF

${B}Done.${N}
  Chat to the assistant number:  @<project> <what to do>     e.g. @${FOUND[0]:-project-a} run the tests
                                 @claude <server question>    housekeeping session in $R/server
                                 rc on / rc off               Remote Control for the project's session
                                 start session                open a fresh session that waits for commands
                                 stop session [force]         exit Claude and close its tmux session (same as close session)
                                 resume session [list|N]      continue a past conversation (claude --resume)
  Watch a session:               tmux attach -t <project>     (detach: Ctrl+B then D)
  Web UI (contacts, QR):         ssh -L 3921:127.0.0.1:3921 -L 3917:127.0.0.1:3917 user@server
                                 then open http://localhost:3921 (assistant) / http://localhost:3917 (work)
  Check everything:              bash setup.sh doctor
EOF
