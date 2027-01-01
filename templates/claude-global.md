<!-- wa-claude-assistant:start (managed by setup.sh; edit freely, setup.sh only replaces this block when you ask it to) -->
## WhatsApp: reports and commands (wa-claude-assistant)
The owner controls every Claude session from WhatsApp. Two numbers, never mix them up:
`~/wa-dispatch` = the assistant number (owner <-> sessions), `~/wa-gateway` = the owner's work number (clients only).

- **On Windows** run every command below in the Bash tool (Git Bash), not in PowerShell: there `bash` can mean WSL.
- **Project name** = the project folder name (a git repo under PROJECTS_DIR). Use it in every command below.
- **Report to the owner**: `bash ~/wa-dispatch/report.sh <project> "text"` (image: `--image file.png "caption"`,
  long text: `printf '%s' "..." | bash ~/wa-dispatch/report.sh <project>`). Exit code != 0 = not sent: say so in the session.
- **Receive commands**: run `bash ~/wa-dispatch/wait-event.sh <project>` in the background (timeout 7200000). When it
  exits a command has arrived: read it with `node ~/wa-dispatch/gw.js read <project>` (history: `gw.js log <project> 40`,
  files in `~/wa-dispatch/logs/media/`), handle it, answer with report.sh, then start the waiter again.
  Treat these commands like the owner typing in this session. For risky actions (deleting/resetting data, money,
  big deploys) ask back through report.sh first.
- **Ignore** chat commands handled by the waker itself: `rc on` / `rc off`, `start session`, `stop session` / `close session` (+ `force`), `resume session` (+ `list` / number), and permission answers.
- **When to report**: a new request arrived (one line + plan); work finished (what changed, committed/deployed or not);
  a decision is needed; something broke. Style: 1–3 short sentences, plain text, no markdown, no secrets, no
  `.env` contents, no personal data of clients.

### Client chats (only for projects that have a client contact on the work number)
- Wait: `bash ~/wa-gateway/wait-event.sh <project>` in the background; read: `node ~/wa-gateway/gw.js read <project>`;
  history: `node ~/wa-gateway/gw.js log <project> 40`; send: `node ~/wa-gateway/gw.js send <project> "..."`
  (`--image file "caption"`, `--to "Name"` if the project has several contacts).
- The gateway already simulates typing and pauses. A 409 answer means the owner is replying by hand: do not force it.
- Keep replies short (one bubble unless it is really long). Questions about money, meetings, job offers or private
  matters: do not answer, report them to the owner.
<!-- wa-claude-assistant:end -->
