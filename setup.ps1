# wa-claude-assistant setup wizard for Windows (native, no WSL). Safe to run again.
#   powershell -ExecutionPolicy Bypass -File setup.ps1            full wizard
#   powershell -ExecutionPolicy Bypass -File setup.ps1 doctor     only check what is installed / running
# Keep this file ASCII: Windows PowerShell 5.1 reads files without a BOM in the system code page.
param([string]$Mode = '')
$R = $PSScriptRoot
Set-Location $R
# Node prints UTF-8; PowerShell 5.1 would read it in the old console code page (broken names, paths and QR codes)
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding($false) } catch { }
$DE = Join-Path $R 'data\dispatch\.env'; $GE = Join-Path $R 'data\gateway\.env'; $AE = Join-Path $R 'data\admin\.env'
$Utf8 = New-Object Text.UTF8Encoding($false)
$Startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'wa-claude-assistant.lnk'

# ---------- helpers ----------
$script:n = 0
function Write-Step($t) { $script:n++; Write-Host "`n== Step $($script:n): $t ==" -ForegroundColor Cyan }
function Write-Ok($t)   { Write-Host "  [ok] $t" -ForegroundColor Green }
function Write-Warn($t) { Write-Host "  [!]  $t" -ForegroundColor Yellow }
function Write-Bad($t)  { Write-Host "  [x]  $t" -ForegroundColor Red }
function Write-Info($t) { Write-Host "  $t" }
function Test-Has($c)   { [bool](Get-Command $c -ErrorAction SilentlyContinue) }
function Read-Answer($q, $d = '') { $p = "  $q"; if ($d) { $p += " [$d]" }; $a = Read-Host $p; if ($a) { $a.Trim() } else { $d } }
function Confirm-Yes($q, $d = 'y') { $h = 'y/N'; if ($d -eq 'y') { $h = 'Y/n' }; $a = Read-Host "  $q [$h]"; if (-not $a) { $a = $d }; $a -match '^[YyJj]' }
function Get-Kv($f, $k) {
  if (-not (Test-Path $f)) { return '' }
  $m = [regex]::Matches([IO.File]::ReadAllText($f), "(?m)^$k=([^\r\n]*)"); if ($m.Count) { $m[$m.Count - 1].Groups[1].Value } else { '' }
}
# set KEY=value: replace the active line, else the first commented one, else append (UTF-8 without BOM: Node reads it)
function Set-Kv($f, $k, $v) {
  $t = [IO.File]::ReadAllText($f); $line = "$k=$v"
  $m = [regex]::Match($t, "(?m)^$k=[^\r\n]*"); if (-not $m.Success) { $m = [regex]::Match($t, "(?m)^# ?$k=[^\r\n]*") }
  if ($m.Success) { $t = $t.Substring(0, $m.Index) + $line + $t.Substring($m.Index + $m.Length) }
  else { if ($t -and -not $t.EndsWith("`n")) { $t += "`n" }; $t += "$line`n" }
  [IO.File]::WriteAllText($f, $t, $Utf8)
}
function Update-Path { $env:Path = (@($env:Path, [Environment]::GetEnvironmentVariable('Path', 'Machine'), [Environment]::GetEnvironmentVariable('Path', 'User')) -ne '') -join ';' }
function Install-App($id, $name) {
  if (-not (Test-Has winget)) { Write-Bad "winget is not available, install $name by hand"; return }
  if (Confirm-Yes "Install $name with winget ($id)?") { winget install --id $id -e --source winget --accept-source-agreements --accept-package-agreements | Out-Host; Update-Path }
}
function Test-Node { if (-not (Test-Has node)) { return $false }; $v = [version]((node -v).TrimStart('v')); $v -ge [version]'20.12.0' }
# Real node folder. fnm/nvm put a per-shell link on PATH that can disappear after a reboot.
function Get-NodeDir { Split-Path (node -p "require('fs').realpathSync.native(process.execPath)") }
function Find-Tmux {
  $c = Get-Command tmux.exe -ErrorAction SilentlyContinue | Select-Object -First 1; if ($c) { return $c.Source }
  foreach ($p in "$env:LOCALAPPDATA\Microsoft\WinGet\Links\tmux.exe", "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\marlocarlo.psmux*\tmux.exe", "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\marlocarlo.psmux*\*\tmux.exe") {
    $f = Get-Item $p -ErrorAction SilentlyContinue | Select-Object -First 1; if ($f) { return $f.FullName }
  }
}
function Find-Claude {
  $list = @("$env:USERPROFILE\.local\bin\claude.exe")
  if (Test-Has node) { $list += (Join-Path (Get-NodeDir) 'node_modules\@anthropic-ai\claude-code\bin\claude.exe') }
  if (Test-Has npm.cmd) { $list += (Join-Path ((npm.cmd root -g) | Select-Object -Last 1) '@anthropic-ai\claude-code\bin\claude.exe') }
  $c = Get-Command claude.exe -ErrorAction SilentlyContinue | Select-Object -First 1; if ($c) { $list = @($c.Source) + $list }
  $list | Where-Object { Test-Path $_ } | Select-Object -First 1
}
function Test-Pillow { if (-not (Test-Has python)) { return $false }; python -c 'import PIL' 2>$null; $LASTEXITCODE -eq 0 }
# Who owns a pm2 name: '' = nobody, 'ours', or the path of another program (never touch that one)
function Get-Pm2Owner($name) {
  $p = node scripts/wizard.mjs pm2-path $name; if (-not $p) { return '' }
  if ($p.StartsWith("$R\", [StringComparison]::OrdinalIgnoreCase)) { 'ours' } else { $p }
}
function Test-PortFree($p) {
  $l = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, $p)
  try { $l.Start(); $true } catch { $false } finally { $l.Stop() }
}
# Hyper-V/WSL/Docker reserve blocks inside the dynamic port range, different ones after each reboot ("listen EACCES").
# Normally that range starts at 49152, but on some PCs at 1024: then only ports below 1024 are safe (3921 -> 921).
function Set-SafePort($file, $key, $default, $app) {
  $p = Get-Kv $file $key; if (-not $p) { $p = $default }; $p = [int]$p
  $dyn = [int](Get-NetTCPSetting -SettingName Internet -ErrorAction SilentlyContinue).DynamicPortRangeStartPort
  $risky = $dyn -gt 0 -and $p -ge $dyn
  $mine = (Get-Pm2Owner $app) -eq 'ours' -and (Get-NetTCPConnection -State Listen -LocalPort $p -ErrorAction SilentlyContinue)
  if (-not $risky -and ($mine -or (Test-PortFree $p))) { return $p }
  foreach ($c in ($default - 3000), ($default - 2990), ($default - 2980), ($default + 10000)) {
    if (Test-PortFree $c) { Set-Kv $file $key $c; Write-Warn "port $p is in use or can be reserved by Windows; using $c for $app"; return $c }
  }
  Write-Bad "no free port found for $app, set $key in $file by hand"; return $p
}
function Start-App([string[]]$names) {
  foreach ($a in $names) {
    $o = Get-Pm2Owner $a
    if ($o -and $o -ne 'ours') { Write-Bad "pm2 already has '$a' from another program: $o. Left untouched."; return $false }
  }
  foreach ($a in $names) {
    if (Get-Pm2Owner $a) { pm2.cmd restart ecosystem.config.cjs --only $a --update-env | Out-Null } else { pm2.cmd start ecosystem.config.cjs --only $a | Out-Null }
    if ($LASTEXITCODE -ne 0) { Write-Bad "could not start $a (pm2 logs $a)"; return $false }
    Write-Ok "$a started"
  }
  return $true
}
function Connect-Number($i) {
  $f = Join-Path $R "data\$i\.env"
  $st = node scripts/wizard.mjs status $i; if ($LASTEXITCODE -ne 0) { Write-Bad "wa-$i is not running: pm2 logs wa-$i"; return $false }
  if ($st -match '"status":"connected"') { Write-Ok "already linked: $st"; if (Confirm-Yes 'Keep this link?') { return $true } }
  Write-Info 'Link by: 1) scanning a QR shown here  2) an 8-letter code typed on the phone (no camera needed)'
  if ((Read-Answer 'Choose 1 or 2' '1') -eq '2') {
    Set-Kv $f PAIR_PHONE ((Read-Answer 'The phone number being linked (international, digits only, e.g. 15551234567)' (Get-Kv $f PAIR_PHONE)) -replace '\D')
  } elseif (Get-Kv $f PAIR_PHONE) { Set-Kv $f PAIR_PHONE '' }
  pm2.cmd restart "wa-$i" --update-env | Out-Null; Start-Sleep 3
  # straight to the console, not through the pipeline: the QR must be drawn exactly as sent
  $p = Start-Process node -ArgumentList 'scripts/wizard.mjs', 'link', $i, '300' -NoNewWindow -Wait -PassThru
  return ($p.ExitCode -eq 0)
}
function Test-Junction($i) {
  $l = Get-Item (Join-Path $env:USERPROFILE "wa-$i") -Force -ErrorAction SilentlyContinue
  if (-not $l) { return '' }
  if ($l.LinkType -and ("$($l.Target)" -ieq (Join-Path $R $i))) { 'ours' } else { 'other' }
}

# ---------- doctor ----------
function Invoke-Doctor {
  Write-Host 'Checking tools' -ForegroundColor Cyan
  if (Test-Has git) { Write-Ok (git --version) } else { Write-Bad 'git missing' }
  $t = Get-Kv $DE TMUX_BIN; if (-not $t) { $t = Find-Tmux }
  if ($t -and (Test-Path $t)) { Write-Ok "psmux: $t" } else { Write-Bad 'psmux (tmux for Windows) missing' }
  if (Test-Node) { Write-Ok "node $(node -v)" } else { Write-Bad 'node >= 20.12 missing' }
  if (Test-Has pm2.cmd) { Write-Ok 'pm2' } else { Write-Bad 'pm2 missing' }
  if (Test-Pillow) { Write-Ok 'python + Pillow (screenshots)' } else { Write-Warn 'python or Pillow missing (reports are sent without a screenshot)' }
  $c = Get-Kv $DE CLAUDE_BIN; if (-not $c) { $c = Find-Claude }
  if ($c -and (Test-Path $c)) { Write-Ok "claude: $c" } else { Write-Bad 'claude.exe not found (run setup.ps1 again after changing the Node version)' }
  if (Test-Path node_modules) { Write-Ok 'npm packages installed' } else { Write-Bad 'npm packages missing (npm ci)' }
  Write-Host 'Checking services' -ForegroundColor Cyan
  foreach ($a in 'wa-dispatch', 'dispatch-waker', 'wa-gateway', 'wa-admin') {
    $o = ''; if ((Test-Node) -and (Test-Has pm2.cmd)) { $o = Get-Pm2Owner $a }
    if ($o -eq 'ours') { Write-Ok "$a is in pm2" } elseif ($o) { Write-Warn "$a in pm2 belongs to another program: $o" } else { Write-Info "$a is not in pm2" }
  }
  foreach ($i in 'dispatch', 'gateway') {
    switch (Test-Junction $i) { 'ours' { Write-Ok "~\wa-$i links to this repo" } 'other' { Write-Warn "~\wa-$i exists but is not a link to this repo" } default { Write-Warn "~\wa-$i missing" } }
  }
  if (Test-Path $Startup) { Write-Ok 'starts at logon' } else { Write-Info 'does not start at logon' }
}
if ($Mode -eq 'doctor') { Invoke-Doctor; exit 0 }

Write-Host 'wa-claude-assistant setup (Windows)' -ForegroundColor Cyan
Write-Host 'Press Enter to accept the value in [brackets]. WhatsApp access uses Baileys, an unofficial library:'
Write-Host 'use numbers you can afford to lose. Do not link the same assistant number on two machines.'

# ---------- 1. tools ----------
Write-Step 'Tools (git, psmux, Node.js, pm2, Python, Claude Code)'
if (-not (Test-Has git)) { Install-App 'Git.Git' 'Git (with Git Bash, needed by Claude Code)' }
if (-not (Find-Tmux)) { Install-App 'marlocarlo.psmux' 'psmux (tmux for Windows)' }
if (-not (Test-Node)) { Install-App 'OpenJS.NodeJS.LTS' 'Node.js LTS' }
if (-not (Test-Has git)) { Write-Bad 'git is required'; exit 1 }
if (-not (Test-Node)) { Write-Bad 'Node.js >= 20.12 is required. Install it, open a new terminal and run setup.ps1 again.'; exit 1 }
$tmux = Find-Tmux; if (-not $tmux) { Write-Bad 'psmux is required: winget install marlocarlo.psmux'; exit 1 }
$NodeDir = Get-NodeDir
if (-not (Test-Path "$NodeDir\pm2.cmd")) { npm.cmd install -g pm2 | Out-Host }
if (-not (Test-Has pm2.cmd)) { Update-Path }
if (-not (Test-Has pm2.cmd)) { Write-Bad 'pm2 is required: npm install -g pm2'; exit 1 }
if (-not (Find-Claude) -and (Confirm-Yes 'Install Claude Code (npm install -g @anthropic-ai/claude-code)?')) { npm.cmd install -g '@anthropic-ai/claude-code' | Out-Host }
$claude = Find-Claude; if (-not $claude) { Write-Bad 'claude.exe not found: https://docs.claude.com/en/docs/claude-code'; exit 1 }
if (-not (Test-Pillow)) {
  if ((Test-Has python) -and (Confirm-Yes 'Install Pillow (lets the waker send screenshots)?')) { python -m pip install --user pillow | Out-Host }
  if (-not (Test-Pillow)) { Write-Warn 'No Python + Pillow: reports are sent without a screenshot' }
}
if (-not (Test-Path node_modules)) { npm.cmd ci --omit=dev | Out-Host; if ($LASTEXITCODE -ne 0) { Write-Bad 'npm ci failed'; exit 1 } }
Write-Ok "node $(node -v), psmux $tmux"; Write-Ok "claude $claude"

# ---------- 2. projects folder ----------
Write-Step 'Projects folder'
Write-Info 'Every git repo directly inside this folder becomes a project: @<folder-name>.'
foreach ($i in 'dispatch', 'gateway') {
  New-Item -ItemType Directory -Force "data\$i" | Out-Null
  if (-not (Test-Path "data\$i\.env")) { Copy-Item "$i\.env.example" "data\$i\.env" }
}
$cur = Get-Kv $DE PROJECTS_DIR; if (-not $cur) { $cur = Split-Path $R }
while ($true) {
  $pd = Read-Answer 'Projects folder' $cur
  if (Test-Path $pd -PathType Container) { break }
  if (Confirm-Yes "$pd does not exist. Create it?") { New-Item -ItemType Directory -Force $pd | Out-Null; break }
}
$pd = (Resolve-Path $pd).ProviderPath; Set-Kv $DE PROJECTS_DIR $pd
$found = @(Get-ChildItem $pd -Directory | Where-Object { Test-Path (Join-Path $_.FullName '.git') } | ForEach-Object { $_.Name.ToLower() })
if ($found.Count) { Write-Ok "projects found: $($found -join ', ')" } else { Write-Warn "no git repos in $pd yet" }
Set-Kv $DE TMUX_BIN $tmux; Set-Kv $DE CLAUDE_BIN $claude
if (Test-Pillow) { Set-Kv $DE PYTHON_BIN (python -c 'import sys;print(sys.executable)') }

# ---------- 3. language, time zone, country code ----------
Write-Step 'Language, time zone, phone numbers'
$l = Get-Kv $DE ASSISTANT_LANG; if (-not $l) { $l = 'en' }
$l = if ((Read-Answer "Language of the assistant's messages: en or id" $l) -match '^id') { 'id' } else { 'en' }
$tz = Get-Kv $DE TIMEZONE; if (-not $tz) { $tz = node -p 'Intl.DateTimeFormat().resolvedOptions().timeZone' }
$tz = Read-Answer 'Time zone for logs (IANA name, e.g. Asia/Jakarta)' $tz
$cc = (Read-Answer 'Country calling code without + (e.g. 62; empty = always type the full number)' (Get-Kv $DE COUNTRY_CODE)) -replace '\D'
foreach ($f in $DE, $GE) { Set-Kv $f ASSISTANT_LANG $l; Set-Kv $f TIMEZONE $tz; Set-Kv $f COUNTRY_CODE $cc }

# ---------- 4. Claude Code ----------
Write-Step 'Claude Code'
if (-not (Confirm-Yes "Is Claude Code already logged in (running 'claude' opens a prompt)?" 'n')) {
  Write-Info 'Open another terminal, run: claude   Log in, leave with /exit, then come back here.'; Read-Host '  Press Enter to continue' | Out-Null
}
Write-Info 'default = ask before edits/commands (forwarded to WhatsApp), acceptEdits = edits allowed, auto = Claude decides'
$pm = Get-Kv $DE WAKER_PERMISSION_MODE; if (-not $pm) { $pm = 'default' }
Set-Kv $DE WAKER_PERMISSION_MODE (Read-Answer 'Permission mode' $pm)
$d = 'y'; if ((Get-Kv $DE SERVER_ALL_PROJECTS) -eq '0') { $d = 'n' }
if (Confirm-Yes 'Let @claude work in all projects (it asks before every change)?' $d) {
  Set-Kv $DE SERVER_ALL_PROJECTS 1; if (-not (Get-Kv $DE SERVER_PERMISSION_MODE)) { Set-Kv $DE SERVER_PERMISSION_MODE default }
} else { Set-Kv $DE SERVER_ALL_PROJECTS 0 }

# ---------- 5. links + start ----------
Write-Step 'Start the assistant (pm2)'
foreach ($i in 'dispatch', 'gateway') {
  switch (Test-Junction $i) {
    'ours'  { Write-Ok "~\wa-$i links to this repo" }
    'other' { Write-Warn "~\wa-$i exists and is not a link to this repo; left untouched (sessions use ~/wa-$i, fix it by hand)" }
    default { New-Item -ItemType Junction -Path (Join-Path $env:USERPROFILE "wa-$i") -Target (Join-Path $R $i) | Out-Null; Write-Ok "~\wa-$i created" }
  }
}
$null = Set-SafePort $DE PORT 3921 'wa-dispatch'
if (-not (Start-App 'wa-dispatch', 'dispatch-waker')) { exit 1 }
$apps = @('wa-dispatch', 'dispatch-waker')

# ---------- 6. assistant number ----------
Write-Step 'Assistant number (dispatch)'
Write-Info 'A separate number: you chat with it to command sessions. Not your personal number.'
if (-not (Connect-Number 'dispatch')) { Write-Bad 'Not linked. Run setup.ps1 again to retry.'; exit 1 }
Write-Step 'Your own number (the one you command from)'
while ($true) {
  $own = Read-Answer 'Your personal WhatsApp number'; if (-not $own) { continue }
  node scripts/wizard.mjs add-contact dispatch $own (Read-Answer 'Your name' 'Owner') '*' | Out-Host; if ($LASTEXITCODE -eq 0) { break }
}

# ---------- 7. work number ----------
Write-Step 'Work number for clients (gateway, optional)'
if (Confirm-Yes 'Set up the work number now?' 'n') {
  $null = Set-SafePort $GE PORT 3917 'wa-gateway'
  if (Start-App 'wa-gateway') {
    $apps += 'wa-gateway'
    if (Connect-Number 'gateway') {
      while (Confirm-Yes 'Add a client contact?') {
        $num = Read-Answer 'Client number'; $nm = Read-Answer 'Client name'; $pj = Read-Answer 'Project (folder name)'
        if ($num -and $nm -and $pj) { node scripts/wizard.mjs add-contact gateway $num $nm $pj | Out-Host }
      }
    }
  }
} elseif ((Get-Pm2Owner 'wa-gateway') -eq 'ours') { $apps += 'wa-gateway' }

# ---------- 8. global CLAUDE.md ----------
Write-Step 'Teach Claude Code how to use WhatsApp (~\.claude\CLAUDE.md)'
$cm = Join-Path $env:USERPROFILE '.claude\CLAUDE.md'; New-Item -ItemType Directory -Force (Split-Path $cm) | Out-Null
$old = ''; if (Test-Path $cm) { $old = [IO.File]::ReadAllText($cm) }
$tpl = [IO.File]::ReadAllText((Join-Path $R 'templates\claude-global.md'))
$block = '(?s)<!-- wa-claude-assistant:start.*?wa-claude-assistant:end -->\r?\n?'
if ($old -match $block) {
  if (Confirm-Yes 'The WhatsApp block is already there. Replace it with the current template?' 'n') {
    Copy-Item $cm "$cm.bak" -Force; [IO.File]::WriteAllText($cm, ([regex]::Replace($old, $block, '').TrimEnd() + "`n`n" + $tpl), $Utf8); Write-Ok 'replaced (backup: CLAUDE.md.bak)'
  }
} elseif ($old -match 'wa-dispatch/(report|lapor)\.sh') { Write-Ok 'your CLAUDE.md already describes wa-dispatch; left untouched' }
else { [IO.File]::AppendAllText($cm, "`n$tpl", $Utf8); Write-Ok "added the WhatsApp block to $cm" }

# ---------- 9. web admin ----------
Write-Step 'Web admin (optional: one password page in front of the UIs)'
if (Confirm-Yes 'Set up the web admin?' 'n') {
  New-Item -ItemType Directory -Force 'data\admin' | Out-Null
  if (-not (Test-Path $AE)) { [IO.File]::WriteAllText($AE, '', $Utf8) }
  $null = Set-SafePort $AE ADMIN_PORT 3900 'wa-admin'
  if (-not (Get-Kv $AE ADMIN_PASSWORD_HASH) -or (Confirm-Yes 'A password is already set. Change it?' 'n')) { node scripts/wizard.mjs admin-password }
  if (Start-App 'wa-admin') { $apps += 'wa-admin' }
} elseif ((Get-Pm2Owner 'wa-admin') -eq 'ours') { $apps += 'wa-admin' }

# ---------- 10. logon ----------
Write-Step 'Start at logon'
Write-Info 'Claude needs your user account, so the assistant starts when you log in, not at boot. Turn off sleep if this PC must stay reachable.'
if (Confirm-Yes 'Start automatically when you log in to Windows?') {
  $s = (New-Object -ComObject WScript.Shell).CreateShortcut($Startup)
  $s.TargetPath = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
  $s.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$R\scripts\windows-start.ps1`" -NodeDir `"$NodeDir`" -Apps `"$($apps -join ',')`""
  $s.WorkingDirectory = $R; $s.WindowStyle = 7; $s.Save(); Write-Ok "shortcut: $Startup"
}

# ---------- 11. test ----------
Write-Step 'Test'
$sp = Get-Kv $DE SERVER_PROJECT; if (-not $sp) { $sp = 'claude' }
node dispatch/gw.js send $sp "Setup finished. Try: @$sp hello"
if ($LASTEXITCODE -eq 0) { Write-Ok 'test message sent to your WhatsApp' } else { Write-Warn 'could not send the test message (pm2 logs wa-dispatch)' }
Write-Host "`nDone. Send @<project> <what to do> to the assistant number." -ForegroundColor Cyan
Write-Host "  Watch a session:    psmux attach -t <project>   (detach: Ctrl+B then D)"
Write-Host "  Web UI:             http://localhost:$(Get-Kv $DE PORT) (assistant), http://localhost:$(Get-Kv $GE PORT) (work)"
Write-Host "  Check everything:   powershell -ExecutionPolicy Bypass -File setup.ps1 doctor"
