# Run by the Session Manager installer, as the person installing (not as administrator), in a
# window they can see: joins the worker or sets up the manager with the session-manager command,
# then runs it as a scheduled task or service. If something fails, the window stays open to say why.
# The pairing code is asked for here, by `worker join` itself: it is never on a command line.
param(
  [ValidateSet('worker', 'manager')] [string]$Role = 'worker',
  [string]$Url = '',
  [string]$Roots = '',
  [string]$Port = '7400',
  [ValidateSet('task', 'service')] [string]$Mode = 'service'
)
$node = Join-Path $PSScriptRoot 'node\node.exe'
$cli = Join-Path $PSScriptRoot 'app\src\cli\main.ts'
$data = if ($env:SM_DATA_DIR) { $env:SM_DATA_DIR } else { Join-Path $env:USERPROFILE '.session-manager' }
$ok = $true

if ($Role -eq 'worker') {
  $join = $true
  if (Test-Path (Join-Path $data 'worker.json')) {
    $answer = Read-Host 'This computer is joined already. Join again with a new pairing code? [y/N]'
    $join = $answer -match '^[yY]'
  }
  if ($join) {
    Write-Host 'Joining this computer to your manager. Make a pairing code in the dashboard (Access, Computers, Add a computer) and type it here.'
    $joinArgs = @($cli, 'worker', 'join', $Url, '--no-service')
    if ($Roots) { $joinArgs += @('--roots', $Roots) }
    & $node @joinArgs
    $ok = $LASTEXITCODE -eq 0
  } else {
    Write-Host 'This computer stays joined as it is.'
  }
} else {
  Write-Host 'Setting up the manager...'
  & $node $cli manager init --port $Port --yes
  $ok = $LASTEXITCODE -eq 0
  if ($ok) { Write-Host ''; Write-Host 'Copy the dashboard token above if it is shown (it is kept in manager.json too).' }
}

if ($ok) {
  Write-Host ''
  Write-Host "Starting the $Role by itself ($Mode)..."
  & $node $cli service install --role $Role --mode $Mode
  $ok = $LASTEXITCODE -eq 0
}

Write-Host ''
if ($ok) {
  Write-Host 'Done. Check this computer any time with: session-manager doctor'
  if ($Role -eq 'manager') { Read-Host 'Press Enter to close' | Out-Null } else { Start-Sleep -Seconds 4 }
  exit 0
}
Write-Host 'Something did not work (see above). You can do it again later from a terminal:'
if ($Role -eq 'worker') { Write-Host '  session-manager worker join <manager address>' } else { Write-Host '  session-manager manager init' }
Write-Host "  session-manager service install --role $Role"
Read-Host 'Press Enter to close' | Out-Null
exit 1
