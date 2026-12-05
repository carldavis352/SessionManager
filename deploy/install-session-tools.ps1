<#
.SYNOPSIS
  Gives AI apps on this Windows PC the session tools (a thin wrapper around `session-manager mcp install`).

.DESCRIPTION
  The session tools let an AI app see and run the sessions on every computer: list devices,
  repositories, tasks and sessions; read a session; start, prompt, stop, restart, resume and move
  sessions; keep tasks. The app starts them on this PC from this copy of Session Manager
  (src\mcp\main.ts) and they reach the manager over the network with a token.

  Asks for a token without showing it: the dashboard token (an AI app token is then made for each
  app, which you can take back on its own under Access) or an AI app token from Access. Each app's
  settings keep their token in plain text, as any MCP server's settings do: only set this up on a
  computer you trust. See docs\mcp.md.

  Needs Node.js 24 or later and this repository.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File deploy\install-session-tools.ps1 -Url https://manager.example.ts.net

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File deploy\install-session-tools.ps1 -Apps claude-desktop,codex -Url https://manager.example.ts.net

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File deploy\install-session-tools.ps1 -Remove
#>
[CmdletBinding()]
param(
  # The manager, as the dashboard is opened from this PC. Default: this PC's worker.json (or manager.json).
  [string]$Url,
  # Which apps: claude-code, claude-desktop, codex, grok, hermes.
  [ValidateSet('claude-code', 'claude-desktop', 'codex', 'grok', 'hermes')][string[]]$Apps = @('claude-code', 'claude-desktop'),
  # Say what would be written, change nothing.
  [switch]$DryRun,
  # Take the tools out of the apps again.
  [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$cli = Join-Path $repo 'src\cli\main.ts'
if (-not (Test-Path $cli)) { throw "No session-manager command in $repo (src\cli\main.ts)." }
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw 'Node.js is not installed (or not on PATH). Install Node.js 24 or later from https://nodejs.org.' }

$common = @()
if ($Url) { $common += @('--url', $Url) }
if ($DryRun) { $common += '--dry-run' }

if ($Remove) {
  foreach ($app in $Apps) { & $node $cli mcp install $app --remove @common }
  return
}

$token = ''
if (-not $DryRun) {
  $secure = Read-Host 'The dashboard token, or an AI app token from Access (not shown)' -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr).Trim() } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
  if (-not $token) { throw 'No token given.' }
}
$failed = 0
foreach ($app in $Apps) {
  Write-Host ''
  Write-Host "== $app"
  # The token goes in on stdin, never on a command line.
  if ($DryRun) { & $node $cli mcp install $app @common } else { $token | & $node $cli mcp install $app --token-stdin @common }
  if ($LASTEXITCODE -ne 0) { $failed++ }
}
$token = $null
if ($failed) { exit 1 }
