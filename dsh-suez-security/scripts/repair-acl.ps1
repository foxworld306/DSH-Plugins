# dsh-suez-security 0.14.0 - standalone credentials-file ACL tool (Windows PowerShell 5.1)
#
# Use this BEFORE DSH starts when ~/.dsh/.credentials.yaml can no longer be
# read by the host (the plugin never gets to activate in that case).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File repair-acl.ps1 -Action inspect
#   powershell -NoProfile -ExecutionPolicy Bypass -File repair-acl.ps1 -Action repair
#   powershell -NoProfile -ExecutionPolicy Bypass -File repair-acl.ps1 -Action restore
#
# Optional: -DshHome "C:\...\dsh-home" (default: $env:DSH_HOME, else
# %USERPROFILE%\.dsh), -NodeExe "C:\...\node.exe" (default: the node that
# comes with DSH or on PATH), -Json (machine-readable output).
#
# It calls scripts/repair-acl-cli.js with the same code the plugin uses:
# process-token SID, one-shot DACL commit, raw backup, read-back verification.
# Exit code 0 = ok, 1 = inspect found problems, 2 = usage, 3 = failed.
[CmdletBinding()]
param(
  [ValidateSet('inspect','repair','restore')]
  [string]$Action = 'inspect',
  [string]$DshHome = '',
  [string]$NodeExe = '',
  [switch]$Json
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$cli = Join-Path $scriptDir 'repair-acl-cli.js'

if (-not (Test-Path -LiteralPath $cli)) {
  Write-Host ('repair-acl-cli.js not found next to this script: ' + $cli)
  exit 2
}

if (-not $DshHome) { $DshHome = $env:DSH_HOME }
if (-not $DshHome) {
  if ($env:USERPROFILE) { $DshHome = Join-Path $env:USERPROFILE '.dsh' }
}
if (-not $DshHome) {
  Write-Host 'Cannot determine the DSH home. Pass -DshHome "<path to dsh-home>".'
  exit 2
}
if (-not (Test-Path -LiteralPath $DshHome)) {
  Write-Host ('DSH home not found: ' + $DshHome)
  exit 2
}

if (-not $NodeExe) { $NodeExe = $env:DSH_NODE_EXECUTABLE }
if (-not $NodeExe) {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { $NodeExe = $cmd.Source }
}
if (-not $NodeExe -or -not (Test-Path -LiteralPath $NodeExe)) {
  Write-Host 'node.exe not found. Pass -NodeExe "<path to node.exe>" (the Node shipped with DSH works).'
  exit 2
}

$nodeArgs = @($cli, '--dsh-home', $DshHome, '--action', $Action)
if ($Json) { $nodeArgs += '--json' }

Write-Host ('dsh-suez-security ACL ' + $Action + ' | DSH home: ' + $DshHome)
& $NodeExe @nodeArgs
$rc = $LASTEXITCODE

if ($rc -eq 0) {
  Write-Host 'Result: OK.'
} elseif ($rc -eq 1) {
  Write-Host 'Result: the credentials file permissions still need attention (see the list above). Run again with -Action repair.'
} elseif ($rc -eq 2) {
  Write-Host 'Result: usage / platform error.'
} else {
  Write-Host 'Result: the action did not complete. The file was left as it was (or restored to its previous permissions). See the code above.'
}
exit $rc
