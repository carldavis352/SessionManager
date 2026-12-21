# Runs Session Manager's manager or worker by itself on Windows. Called by
# `session-manager service install|uninstall|status|restart|stop|start` (which fills in every parameter); it
# can be run by hand the same way. -DryRun says what it would do and changes nothing.
#
# The part has to run as you, to use your AI CLIs' logins, and a Windows service can only run as
# you by storing your password. So a scheduled task runs it as you, with no password stored:
#   -Mode task     the task starts when you sign in (no administrator rights needed);
#   -Mode service  the service <Name> (session-manager-service.cs, built here with the C# compiler
#                  that comes with Windows) starts the task at boot, starts it again if it stops,
#                  and ends it when the service is stopped. Installing it asks for administrator
#                  approval once; afterwards you can restart, stop and start it without.
# stop turns the task off (so neither sign-in nor the service starts it), stops the service if there
# is one, and makes sure the part's own node process is gone; start turns it on and starts it.
# Only processes of that account running this copy's own main.ts (its full path, as a whole
# argument) are ever stopped, so another copy of Session Manager, or another account's, is left alone.
param(
  [ValidateSet('install', 'uninstall', 'status', 'restart', 'stop', 'start')] [string]$Action = 'status',
  [ValidateSet('worker', 'manager')] [string]$Role = 'worker',
  [ValidateSet('task', 'service')] [string]$Mode = 'task',
  [ValidatePattern('^[a-z0-9][a-z0-9-]{0,40}$')] [string]$Name = 'session-manager-worker',
  [string]$TaskName = 'Session Manager (worker)',
  [string]$AppDir = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path,
  [string]$Node = '',
  [string]$DataDir = (Join-Path $env:USERPROFILE '.session-manager'),
  [switch]$CustomDataDir,
  [switch]$DryRun,
  # Filled in when the script runs itself again as administrator.
  [string]$User = "$env:USERDOMAIN\$env:USERNAME",
  [string]$Report
)
$ErrorActionPreference = 'Stop'

$script = Join-Path $AppDir "src\$Role\main.ts"
$log = Join-Path $DataDir "$Role.log"
# Not in the app folder or your profile: a service program you could change without administrator
# rights would let any program running as you become SYSTEM.
$serviceDir = Join-Path $env:ProgramFiles 'Session Manager\service'
$exe = Join-Path $serviceDir "$Name.exe"
$source = Join-Path $PSScriptRoot 'session-manager-service.cs'

function Say([string]$text) {
  if ($Report) { Add-Content -Path $Report -Value $text -Encoding UTF8 } else { Write-Host $text }
}
function Quote([string]$text) { "'" + $text.Replace("'", "''") + "'" }
function Test-Admin {
  ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# The account the part runs as, by its SID: only its processes are ever counted or stopped. A task
# already registered says whose it is (the uninstaller runs as an administrator, not as that person).
if ($Action -ne 'install') {
  $registered = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($registered -and $registered.Principal.UserId) { $User = $registered.Principal.UserId }
}
$sid = (New-Object Security.Principal.NTAccount($User)).Translate([Security.Principal.SecurityIdentifier]).Value
# This copy's main.ts as a whole argument (alone, or quoted), never as part of a longer path.
$scriptArg = '(^|[\s"''])' + [regex]::Escape($script) + '($|[\s"''])'

# Everything started for this copy's part, as that account: the supervising PowerShell loop and node itself.
function Get-Part {
  foreach ($name in 'powershell.exe', 'node.exe') {
    Get-CimInstance Win32_Process -Filter "Name='$name'" |
      Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine -match $scriptArg } |
      Where-Object { (Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid -ErrorAction SilentlyContinue).Sid -eq $sid }
  }
}

# sc.exe reports failure only by its exit code.
function Invoke-Sc {
  $output = & sc.exe @args
  if ($LASTEXITCODE -ne 0) { throw "sc.exe $($args[0]) failed ($LASTEXITCODE): $($output -join ' ')" }
  $output
}

function Stop-Part {
  $service = Get-Service $Name -ErrorAction SilentlyContinue
  if ($service -and $service.Status -ne 'Stopped') {
    Stop-Service $Name -Force
    $service.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(60))
  }
  try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction Stop } catch {}
  # Ending the task does not end what it started; the loop goes first, or it would start node again.
  Get-Part | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

# Takes out what an install made: the service, its program and the task.
function Remove-Part {
  Stop-Part
  if (Get-Service $Name -ErrorAction SilentlyContinue) { Invoke-Sc delete $Name | Out-Null }
  try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop } catch {}
  Remove-Item $exe -Force -ErrorAction SilentlyContinue
}

# Whether the service got the part running: Windows may refuse to run a task for an account before it
# signs in (S4U; the task then never runs, result 0x41303). Waits up to $Seconds for the part's
# process, or for the task to have run at all.
function Wait-Started([int]$Seconds) {
  for ($i = 0; $i -lt $Seconds; $i++) {
    if (@(Get-Part).Count) { return $null }
    Start-Sleep -Seconds 1
  }
  $info = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction SilentlyContinue
  if (-not $info) { return 'no task' }
  $code = [int64]$info.LastTaskResult
  if ($code -lt 0) { $code += 4294967296 }
  # Never run (0x41303), or Windows could not start it (an error code, like a logon refused: 0x8...).
  # Any other result is the part's own exit: it ran and stopped already, which its log explains.
  if ($code -eq 0x41303 -or $code -ge 2147483648) { return ('0x{0:X}' -f $code) }
  return $null
}

# The command the task runs. With -Loop it starts node again whenever it exits (Task Scheduler's own
# restart does not cover a process that crashes); the service does that itself otherwise. Windows
# PowerShell writes UTF-16 unless told otherwise; the log rolls over once at 5 MB.
function Task-Command([bool]$Loop) {
  $setup = "`$PSDefaultParameterValues['Out-File:Encoding'] = 'utf8'; `$env:NODE_NO_WARNINGS = '1'; "
  if ($CustomDataDir) { $setup += "`$env:SM_DATA_DIR = $(Quote $DataDir); " }
  $once = "if ((Test-Path $(Quote $log)) -and (Get-Item $(Quote $log)).Length -gt 5MB) { Move-Item $(Quote $log) $(Quote "$log.old") -Force }; " +
    "('--- started ' + (Get-Date -Format s) + ' ---') >> $(Quote $log); & $(Quote $Node) $(Quote $script) *>> $(Quote $log)"
  if ($Loop) { return $setup + "while (`$true) { $once; Start-Sleep -Seconds 5 }" }
  return $setup + $once
}

# Service mode, and taking a service away, need administrator rights: this runs itself again with them.
$needsAdmin = ($Action -eq 'install' -and $Mode -eq 'service') -or ($Action -eq 'uninstall' -and (Get-Service $Name -ErrorAction SilentlyContinue))
if ($needsAdmin -and -not (Test-Admin) -and -not $DryRun) {
  $Report = Join-Path $env:TEMP "session-manager-service-$PID.txt"
  $pass = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-Action', $Action, '-Role', $Role, '-Mode', $Mode, '-Name', $Name,
    '-TaskName', "`"$TaskName`"", '-AppDir', "`"$AppDir`"", '-Node', "`"$Node`"", '-DataDir', "`"$DataDir`"", '-User', "`"$User`"", '-Report', "`"$Report`"")
  if ($CustomDataDir) { $pass += '-CustomDataDir' }
  try {
    $elevated = Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -ArgumentList ($pass -join ' ') -Wait -PassThru
  } catch {
    Write-Host "Could not get administrator rights, so nothing was changed. ($($_.Exception.Message))"
    exit 1
  }
  if (Test-Path $Report) { Get-Content $Report; Remove-Item $Report }
  exit $elevated.ExitCode
}

try {
  switch ($Action) {
    'status' {
      $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
      $service = Get-Service $Name -ErrorAction SilentlyContinue
      Say "Scheduled task '$TaskName': $(if ($task) { $task.State } else { 'not installed' })"
      Say "Service '$Name': $(if ($service) { $service.Status } else { 'not installed' })"
      $running = @(Get-Part | Where-Object { $_.Name -eq 'node.exe' })
      Say "The $Role is $(if ($running.Count) { "running (process $($running.ProcessId -join ', '))" } else { 'not running' }). Log: $log"
      if ($task -and $task.State -eq 'Disabled') { Say "The task is turned off: it was stopped on purpose, and nothing starts it until session-manager service start." }
    }
    'stop' {
      $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
      if (-not $task) { throw "'$TaskName' is not installed, so there is nothing to stop (session-manager service install sets it up)." }
      if ($DryRun) { Say "Would turn off the task '$TaskName', stop the service '$Name' (if there is one), and end the $Role's own processes."; break }
      # Off first, so nothing starts it again while it is being stopped.
      Disable-ScheduledTask -TaskName $TaskName | Out-Null
      Stop-Part
      for ($i = 0; $i -lt 15 -and @(Get-Part | Where-Object { $_.Name -eq 'node.exe' }).Count; $i++) { Start-Sleep -Seconds 1 }
      $left = @(Get-Part | Where-Object { $_.Name -eq 'node.exe' })
      if ($left.Count) { throw "The task is off, but the $Role is still running (process $($left.ProcessId -join ', ')). End it in Task Manager, or run this again from an administrator window." }
      Say "Turned off '$TaskName'$(if (Get-Service $Name -ErrorAction SilentlyContinue) { " and stopped the service '$Name'" }); the $Role is not running."
    }
    'start' {
      $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
      if (-not $task) { throw "'$TaskName' is not installed (session-manager service install sets it up)." }
      if ($DryRun) { Say "Would turn on the task '$TaskName' and start $(if (Get-Service $Name -ErrorAction SilentlyContinue) { "the service '$Name'" } else { 'it' })."; break }
      Enable-ScheduledTask -TaskName $TaskName | Out-Null
      if (Get-Service $Name -ErrorAction SilentlyContinue) { Start-Service $Name } elseif (-not @(Get-Part).Count) { Start-ScheduledTask -TaskName $TaskName }
      Say "Turned on '$TaskName'; the $Role is starting. Log: $log"
    }
    'restart' {
      $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
      if ($task -and $task.State -eq 'Disabled') { throw "The task '$TaskName' is turned off (stopped on purpose): session-manager service start brings it back." }
      # The running part is asked to exit, and whatever looks after it starts the current code. A
      # normal window may not stop a process the service started, so this is a request, not a kill.
      $request = Join-Path $DataDir "$Role.restart"
      if ($DryRun) { Say "Would create $request and wait for the $Role to take it; if nothing does, start the task."; break }
      Set-Content -Path $request -Value (Get-Date -Format s)
      for ($i = 0; $i -lt 15 -and (Test-Path $request); $i++) { Start-Sleep -Seconds 1 }
      if (-not (Test-Path $request)) { Say "The $Role is restarting on the current code; it is back within a few seconds."; break }
      Remove-Item $request -Force
      if (Get-Service $Name -ErrorAction SilentlyContinue) { Restart-Service $Name } else { Start-ScheduledTask -TaskName $TaskName }
      Say "The $Role was not running; started it."
    }
    'uninstall' {
      if ($DryRun) { Say "Would stop the $Role, remove the service '$Name' (if there is one) and the task '$TaskName', and keep $DataDir."; break }
      Remove-Part
      Say "Removed '$TaskName'$(if ($Mode -eq 'service') { " and the service '$Name'" }). Settings and data are kept in $DataDir."
    }
    'install' {
      if (-not $Node) { $Node = (Get-Command node -ErrorAction Stop).Source }
      if (-not (Test-Path $script)) { throw "$script is not there: is -AppDir right?" }
      if (-not (Test-Path (Join-Path $DataDir "$Role.json"))) { throw "There is no $Role.json in $DataDir yet." }
      $loop = $Mode -eq 'task'
      $command = Task-Command $loop
      # conhost --headless gives it a console with no window (a hidden PowerShell window is taken over
      # by Windows Terminal as a tab, and closing that tab would end it).
      $taskAction = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless powershell.exe -NoProfile -Command `"$command`"" -WorkingDirectory $AppDir
      $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
        -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
      if ($DryRun) {
        Say "Would register the scheduled task '$TaskName' (as $User$(if ($loop) { ', at sign-in' } else { ', no password stored, started by the service' })) running:"
        Say "  conhost.exe --headless powershell.exe -NoProfile -Command `"$command`""
        if ($Mode -eq 'service') { Say "Would build $source into $exe and install the service '$Name' (starts with Windows) to look after it." }
        break
      }
      Stop-Part
      if ($Mode -eq 'task') {
        $principal = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Limited
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $User
        Register-ScheduledTask -TaskName $TaskName -Action $taskAction -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
        Start-ScheduledTask -TaskName $TaskName
        Say "'$TaskName' is registered and started; it starts when you sign in. Log: $log"
        break
      }
      # S4U: runs as the user whether or not they are signed in, with no stored password.
      $principal = New-ScheduledTaskPrincipal -UserId $User -LogonType S4U -RunLevel Limited
      Register-ScheduledTask -TaskName $TaskName -Action $taskAction -Settings $settings -Principal $principal -Force | Out-Null
      # By default only whoever made a task may run it; the service runs as SYSTEM, so it may too.
      $scheduler = New-Object -ComObject Schedule.Service
      $scheduler.Connect()
      $scheduler.GetFolder('\').GetTask($TaskName).SetSecurityDescriptor("D:(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;$sid)", 0)

      New-Item -ItemType Directory -Force $serviceDir | Out-Null
      $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
      $built = & $csc /nologo /target:winexe /optimize+ "/out:$exe" /reference:System.ServiceProcess.dll /reference:System.Management.dll $source
      if ($LASTEXITCODE -ne 0) { throw "Could not build the service: $($built -join ' ')" }
      $binary = "`"$exe`" --service $Name --task `"$TaskName`" --script `"$script`" --user-sid $sid"
      if (Get-Service $Name -ErrorAction SilentlyContinue) {
        # Straight into the registry: sc.exe's binPath= splits a quoted path under Windows PowerShell.
        Set-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Services\$Name" -Name ImagePath -Value $binary -Type ExpandString
      } else {
        New-Service -Name $Name -DisplayName "Session Manager $Role" -BinaryPathName $binary -StartupType Automatic -DependsOn Schedule, Winmgmt `
          -Description "Keeps the Session Manager $Role running, so this computer shows up in the dashboard." | Out-Null
        # If the service itself ever stops by accident, Windows starts it again after a minute.
        Invoke-Sc failure $Name reset= 86400 actions= restart/60000/restart/60000/restart/60000 | Out-Null
      }
      # Lets the user restart it after an update without administrator rights.
      $access = (Invoke-Sc sdshow $Name | Where-Object { $_ }) -join ''
      if ($access -notlike "*$sid*") {
        $entry = "(A;;CCLCSWRPWPLORC;;;$sid)"
        $audit = $access.IndexOf('S:')
        $access = if ($audit -ge 0) { $access.Insert($audit, $entry) } else { $access + $entry }
        Invoke-Sc sdset $Name $access | Out-Null
      }
      Start-Service $Name
      $refused = Wait-Started 45
      if ($refused) {
        # Not left installed and never running: taken out again, and the reason said.
        Remove-Part
        throw "The service started, but Windows did not run the $Role for $User before sign-in (task result $refused), so nothing was left installed. Some accounts cannot run tasks that way. Start it when you sign in instead: session-manager service install --role $Role --mode task"
      }
      Say "The service '$Name' is installed and running, and starts with Windows. It runs the $Role as $User. Log: $log"
    }
  }
} catch {
  Say "Failed: $($_.Exception.Message)"
  exit 1
}
