# Starts the assistant at logon (setup.ps1 puts a shortcut to this file in the Startup folder).
# Only this repo's apps are started; other pm2 apps on the PC are left alone.
param([Parameter(Mandatory)][string]$NodeDir, [string]$Apps = 'wa-dispatch,dispatch-waker')
$env:Path = "$NodeDir;$env:Path"
Set-Location (Split-Path $PSScriptRoot)
& "$NodeDir\pm2.cmd" start ecosystem.config.cjs --only $Apps
