# wa-claude-assistant

**English** | [Bahasa Indonesia](README.id.md)

Run [Claude Code](https://docs.claude.com/en/docs/claude-code) sessions on a server and control them from WhatsApp.

- **Command any project from your phone.** Send `@project-a fix the failing test` to your assistant number. If no
  session is running, one is started in tmux. It reads the command, does the work and reports back in the chat,
  screenshots included.
- **Let sessions answer your clients (optional).** Link the number you use with clients. Each client is tied to a
  project, and that project's session reads their messages and replies with human-like typing delays. If you reply
  by hand from your phone, the gateway holds back.
- **Approve from chat.** Claude's permission dialogs ("Do you want to proceed?") are forwarded to WhatsApp with a
  screenshot of the session. Answer `@project-a 1` or `@project-a n no, use the other file`.
- **Housekeeping.** `@claude why is the disk full?` starts a server-maintenance session that closes itself when idle.
  `rc on` gives you a Remote Control link (claude.ai) for a session. `close session` exits it, `resume` brings the
  conversation back.

> WhatsApp access uses [Baileys](https://github.com/WhiskeySockets/Baileys), an unofficial library, not the
> WhatsApp Business API. Accounts can be banned for spam-like use. There are per-hour send limits, but use numbers
> you can afford to lose. This project is not affiliated with WhatsApp, Meta or Anthropic.

## How it works

```
 you (phone) ──► assistant number ──► wa-dispatch ──► logs/<project>.events ──► Claude session (tmux "<project>")
     ▲                                     ▲                    │                         │
     └──────── reports, screenshots ◄──────┴── report.sh ◄──────┼─────────────────────────┘
                                                                │ unread after 15 s?
                                                      dispatch-waker: start/nudge the tmux session,
                                                      forward permission dialogs, rc on/off, close/resume

 client ──► work number ──► wa-gateway ──► logs/<project>.events ──► same project session ──► gw.js send
```

There is one codebase and four pm2 processes (`ecosystem.config.cjs`):

| Process | Port | What it is |
|---|---|---|
| `wa-dispatch` | 3921 | The **assistant number**. It routes your messages to projects (`@project` prefix, quoting a report, or the last project you used) and sends the sessions' reports to you. |
| `dispatch-waker` | – | It watches for commands nobody has read. It starts or nudges the project's tmux session, answers "Trust this folder?", relays permission dialogs, and handles `rc on/off`, `close session`, `resume` and `start session`. |
| `wa-gateway` | 3917 | The **work number** (optional). It records chats from registered clients, simulates typing when replying, and keeps to a per-hour limit. |
| `wa-admin` | 3900 | Optional web login in front of the UIs, to open them from outside without SSH (see Web UI). |

The sessions talk to these processes through small shell commands (`~/wa-dispatch/report.sh`,
`~/wa-dispatch/wait-event.sh`, `~/wa-gateway/gw.js send ...`). Your global `~/.claude/CLAUDE.md` tells them how
(the template is in `templates/claude-global.md`). A session runs a "waiter" in the background, so a new message
wakes it immediately.

## Requirements

- A Linux server (any distro with apt, dnf, yum, pacman or zypper; tested on AlmaLinux 9), or Windows 10/11 (see [Windows](#windows-native-no-wsl)).
- **git**, **tmux**, **curl**, **Node.js ≥ 20.12**, **pm2**, **python3** (+ Pillow for screen screenshots).
- **Claude Code**, logged in to your account.
- Two WhatsApp numbers. One is the **assistant** (a spare number). The other is your **personal number**, which you
  command from. A third, the **work number** used with clients, is optional.

`setup.sh` checks all of these and offers to install whatever is missing.

## Quick start

```bash
git clone https://github.com/areesmoon/wa-claude-assistant.git ~/wa-claude-assistant
cd ~/wa-claude-assistant
bash setup.sh
```

The wizard walks you through these steps. You can run it again at any time: it detects finished steps and
lets you skip them.

1. **Tools.** It installs whatever is missing: git, tmux, Node.js, pm2, Pillow and Claude Code.
2. **Projects folder.** Pick where your repos live, e.g. `~/projects`, `/home/me/work` or `/root`. Every git repo
   directly inside it becomes a project addressed as `@<folder-name>`. New repos are picked up within 30 seconds,
   no restart needed.
3. **Language, time zone, country code.** The language is for the assistant's own messages (`en` or `id`). The time
   zone is for log timestamps. The country code lets you type local numbers like `0812…`.
4. **Claude Code.** Log in once (`claude` in another terminal), then choose the permission mode for sessions the
   waker starts (`default`, `acceptEdits` or `auto`).
5. **Start.** It creates the links `~/wa-dispatch` and `~/wa-gateway` and starts `wa-dispatch` and
   `dispatch-waker` with pm2.
6. **Assistant number.** Link it by scanning a QR code printed in the terminal, or with an 8-letter pairing code
   typed on the phone.
7. **Your number.** Register your personal number as the owner (project `*` = all projects). Only registered
   contacts can give commands.
8. **Work number (optional).** Link it the same way, then add clients: number, name, project.
9. **CLAUDE.md.** It adds the WhatsApp instructions block to `~/.claude/CLAUDE.md`.
10. **Boot and test.** It runs `pm2 save` and `pm2 startup`, then sends a test message to your WhatsApp.

Check everything later with `bash setup.sh doctor`.

## Windows (native, no WSL)

Same code, with [psmux](https://github.com/psmux/psmux) in place of tmux. In PowerShell:

```powershell
git clone https://github.com/areesmoon/wa-claude-assistant.git
cd wa-claude-assistant
powershell -ExecutionPolicy Bypass -File setup.ps1          # add "doctor" to only check
```

The wizard offers to install what is missing with winget (Git for Windows, psmux, Node.js) and follows the same steps
as above. Differences from Linux:

- It starts when you **log in** (a shortcut in the Startup folder), not at boot. Turn off sleep if the PC must stay reachable.
- Watch a session with `psmux attach -t project-a`.
- Sessions run their commands in Git Bash. In PowerShell, `bash` can mean WSL, so do not run `report.sh` from there.
- Sessions started by the waker do not update Claude Code themselves: closing one halfway through an update breaks
  `claude.exe`. Update it yourself while no session is running.
- Full program paths are saved in `data/dispatch/.env` (`CLAUDE_BIN`, `TMUX_BIN`, `PYTHON_BIN`). Run `setup.ps1` again after
  changing your Node version.
- Ports can differ from the defaults: on some PCs Windows reserves 3921 (`listen EACCES`), and the wizard then uses 921.
- Do not link the same assistant number on a server and a PC: both would act on every command.

## Using it

Send these to the assistant number:

| Message | What happens |
|---|---|
| `@project-a add a dark mode toggle` | The project's session gets the command; it is started in tmux if needed. |
| *(reply/quote a report)* `also on mobile` | The message goes to the project that sent the report. |
| `and the footer too` *(no prefix)* | It goes to the project you used in the last 30 minutes (`DISPATCH_STICKY_MIN`). |
| `@claude check disk space` | A server housekeeping session in `server/` (rules in `server/CLAUDE.md`). It closes after 30 idle minutes. |
| `@project-a rc on` / `rc off` | Turns Remote Control on or off for that session, and replies with the claude.ai link. |
| `@project-a stop session` or `close session` (`force`) | Exits Claude and closes the tmux session; the conversation is kept and can be resumed. It waits until the session is idle, unless you add `force`. |
| `@project-a resume session` / `resume list` / `resume 2` | Continues a past conversation after `close session` (`claude --resume`): the newest, a numbered list, or number 2 from it. |
| `@project-a start session` | Opens a new session that just waits for commands. |
| `@project-a 2` / `@project-a ya` / `@project-a n use the staging DB` | Answers a forwarded permission dialog. A "No" choice can carry an instruction. |

Photos and documents you send are saved to `~/wa-dispatch/logs/media/`, and the session gets the file path.
To watch a session live, run `tmux attach -t project-a` (detach with Ctrl+B, then D).

**Sharing the number with another bot?** WhatsApp sends every message to every linked device, so both bots see your chats. Set `DISPATCH_STRICT=1` in `data/dispatch/.env` (then `pm2 restart wa-dispatch`): only messages starting with `@project`, or replies to a project's message, are taken; anything else is ignored without a reply. An unknown `@name` still gets a hint, so give the other bot its own prefix (for example `!`). Group chats are always ignored.

## Web UI

Each instance has a small page for its link status, QR code, logout and contacts. Contacts are listed in priority
order: who receives which project's reports. It only listens on 127.0.0.1, so open it through an SSH tunnel:

```bash
ssh -L 3921:127.0.0.1:3921 -L 3917:127.0.0.1:3917 user@your-server
# assistant: http://localhost:3921    work number: http://localhost:3917
```

### Web admin (open the UIs without SSH)

`wa-admin` (port 3900, also localhost only) puts one password login in front of every instance:
`/dispatch/`, `/gateway/`. It adds each instance's `GATEWAY_TOKEN` itself, so the instances stay closed.

```bash
node scripts/wizard.mjs admin-password      # asks for a password (min. 12 characters), stores only a scrypt hash
pm2 start ecosystem.config.cjs --only wa-admin && pm2 save
```

Wrong passwords lock that IP for 15 minutes after 5 tries (and everyone after 20 tries in total). Sessions last
7 days (`ADMIN_SESSION_DAYS` in `data/admin/.env`); changing the password (on the page itself, or with the command above) logs everyone out. Then make port 3900
reachable in one of these ways. Always use HTTPS: this page controls your WhatsApp numbers.

**Cloudflare Tunnel** (your domain on Cloudflare; no open ports, HTTPS included). Install
[cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/), then:

```bash
cloudflared tunnel login                          # open the link, pick your domain
cloudflared tunnel create wa-admin                # prints the tunnel id
cloudflared tunnel route dns wa-admin wa.example.com
```

Write `/etc/cloudflared/config.yml`:

```yaml
tunnel: wa-admin
credentials-file: /root/.cloudflared/<tunnel-id>.json
ingress:
  - hostname: wa.example.com
    service: http://127.0.0.1:3900
  - service: http_status:404
```

and run `sudo cloudflared service install`. Recommended: in the Cloudflare dashboard add an **Access** application
for `wa.example.com` (Zero Trust → Access → Applications, policy "emails: you"), so Cloudflare asks for a one-time
code by email before the login page shows. Without a domain, `cloudflared tunnel --url http://127.0.0.1:3900`
gives a temporary `*.trycloudflare.com` address.

**Tailscale** (no domain, nothing public; works behind NAT and on a home PC): install Tailscale on the server and
your phone, run `sudo tailscale serve --bg 3900`, and open `https://<machine>.<tailnet>.ts.net`.

**Reverse proxy** (Nginx, Apache, Caddy) with a certificate: proxy your (sub)domain to `http://127.0.0.1:3900`
and pass `X-Forwarded-For` / `X-Forwarded-Proto`.

Contacts are stored in `data/<instance>/contacts.json`. A contact's `project` can be `*`, one name, or a list like
`project-a,project-b`. Changes apply right away.

**Groups (work number only).** A WhatsApp group can be a project contact too: in *Add contact*, pick the 👥 group from the list (its id ends in `@g.us`). Every message in that group reaches the session as `Sender: text`, and `send` posts into the group. Groups that aren't registered are ignored, and the assistant number never reads groups. Tell the session in its CLAUDE.md when to answer, for example only when a message is about the project.

### Browser on the server (optional, Linux)

Lets you log in to a website by hand in a Chromium of the server, from your laptop or phone. Claude's Playwright MCP can
then use that login (start it with `--user-data-dir ~/.browser-profile`) without ever seeing your password.
Needs chromium, Xvfb, x11vnc, websockify and noVNC. Turn it on in `data/admin/.env`, then `pm2 restart wa-admin`:

```bash
ADMIN_BROWSER=1
# BROWSER_PROFILE=/root/.browser-profile   NOVNC_DIR=/usr/share/novnc
# BROWSER_IDLE_MIN=15   BROWSER_MAX_MIN=60   BROWSER_CODE_PROJECT=claude   (contacts of this project get the code)
```

Web admin → **Open browser** → type the address → enter the one-time code the assistant number sends you → log in → **Done**.
Nothing runs before the code is accepted, and it closes by itself when idle. Whoever gets in here controls a browser with
your logins that runs as the user of `wa-admin`, so keep the password strong and prefer Access or Tailscale in front of it.

## Configuration

Settings live in `data/dispatch/.env` and `data/gateway/.env`. The wizard creates them from
`dispatch/.env.example` and `gateway/.env.example`, where every setting is commented. These are the important ones:

| Setting | Default | Meaning |
|---|---|---|
| `PROJECTS_DIR` | home folder | Every git repo directly inside it is a project. |
| `DISPATCH_PROJECTS` | – | Extra project names that are not git repos. |
| `WAKER_PROJECT_DIRS` | – | `name:/path,...` for projects outside `PROJECTS_DIR`. |
| `ASSISTANT_LANG` | `en` | Language of the bot's messages and web UI: `en` or `id`. |
| `TIMEZONE` | system | IANA time zone for log timestamps. |
| `COUNTRY_CODE` | – | Turns local numbers (`0…`) into international ones. |
| `WAKER_PERMISSION_MODE` | `default` | `--permission-mode` for the sessions the waker starts. |
| `WAKER_GRACE_SEC` | 15 | How long a command may stay unread before the waker steps in. |
| `WAKER_MAX_PER_DAY` | 20 | Maximum automatic wake-ups per project per day. |
| `WAKER_AUTO_RC` | 0 | `1` = new sessions start with Remote Control on. |
| `SERVER_PROJECT` | `claude` | Name of the housekeeping project. Leave it empty to turn it off. |
| `SERVER_ALL_PROJECTS` | 0 | `1` = `@claude` works in `PROJECTS_DIR` itself, so in every project, instead of `server/`. |
| `SERVER_PERMISSION_MODE` | – | Permission mode for `@claude` only. Use `default` with `SERVER_ALL_PROJECTS=1`. |
| `WAKER_IDLE_CLOSE` | `claude:30` | Closes idle sessions, e.g. `claude:30,project-a:120`. |
| `WAKER_RELAY_PERMISSION` | 1 | Forward permission dialogs to chat. |
| `MAX_PER_HOUR` | 20 (gateway) | Outgoing message limit per project per hour. |
| `DEBOUNCE_*`, `TYPE_*`, `GAP_*` | see file | How long the gateway waits before reacting, and how long it "types". |
| `GATEWAY_TOKEN` | – | Required if you change `HOST` from 127.0.0.1. |
| `PAIR_PHONE` | – | Link with a pairing code instead of a QR code. |

Restart after editing: `pm2 restart wa-dispatch dispatch-waker` (or `wa-gateway`).

## Commands for sessions

```bash
bash ~/wa-dispatch/report.sh <project> "text"             # report to the owner (--image file.png "caption"); lapor.sh = old alias
bash ~/wa-dispatch/wait-event.sh <project>                # exits when a command arrives
node ~/wa-dispatch/gw.js read|log <project> [n]           # mark read / history
bash ~/wa-gateway/wait-event.sh <project>                 # exits when a client writes
node ~/wa-gateway/gw.js read|log|send <project> ...       # client chat (send: --image, --doc, --to, --split, --stdin)
```

## Files

```
setup.sh            setup wizard (and `setup.sh doctor`); setup.ps1 = the same for Windows
core/               WhatsApp server (Baileys + HTTP API + web UI), CLI, waiter, project list, messages (i18n.js)
dispatch/ gateway/  per-instance entry points; ~/wa-dispatch and ~/wa-gateway link here
waker/              dispatch-waker + tmux screenshot helper
server/             working folder of the @claude housekeeping session (put server-specific notes in CLAUDE.local.md)
templates/          block for ~/.claude/CLAUDE.md
scripts/            wizard helper, optional browser-login.sh (log in to a site once for Playwright MCP), legacy migration
data/<instance>/    .env, auth/, logs/, contacts.json (never committed)
```

## Security notes

- The HTTP APIs listen on 127.0.0.1 by default. Do not expose them without `GATEWAY_TOKEN`; to reach the UIs
  from outside, use `wa-admin` behind HTTPS (preferably with Cloudflare Access or Tailscale).
- `data/*/auth/` is a logged-in WhatsApp session. Treat it like a password.
- Sessions can only send to registered contacts. The work number never accepts commands; only assistant contacts
  can command sessions.
- With `WAKER_PERMISSION_MODE=auto` or `acceptEdits`, anyone holding your phone can make Claude change code.
  Keep `default` if you are unsure.

## License

MIT, see [LICENSE](LICENSE). Code comments are partly in Indonesian.
