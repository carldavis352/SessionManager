# Run by the Session Manager installer, as the person installing (not as administrator), in a
# window they can see: joins the worker or sets up the manager with the session-manager command,
# then runs it as a scheduled task or service. If something fails, the window stays open to say why.
param(
  [ValidateSet('worker', 'manager')] [string]$Role = 'worker',
  [string]$Url = '',
  [string]$Code = '',
  [string]$Roots = '',
  [string]$Port = '7400',
  [ValidateSet('task', 'service')] [string]$Mode = 'service'
)
$node = Join-Path $PSScriptRoot 'node\node.exe'
$cli = Join-Path $PSScriptRoot 'app\src\cli\main.ts'
$ok = $true

if ($Role -eq 'worker') {
  if ($Code) {
    Write-Host 'Joining this computer to your manager...'
    $join = @($cli, 'worker', 'join', $Url, $Code, '--no-service')
    if ($Roots) { $join += @('--roots', $Roots) }
    & $node @join
    $ok = $LASTEXITCODE -eq 0
  } else {
    Write-Host 'No pairing code given: this computer stays joined as it is.'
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
if ($Role -eq 'worker') { Write-Host '  session-manager worker join <manager address> <pairing code>' } else { Write-Host '  session-manager manager init' }
Write-Host "  session-manager service install --role $Role"
Read-Host 'Press Enter to close' | Out-Null
exit 1
