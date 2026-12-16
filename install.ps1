# Installs or updates the gateway. Safe to run again. Undo with: install.ps1 -Uninstall
param([switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$src = $PSScriptRoot
$dst = "$HOME\.qwen-free"
$bin = "$dst\bin"
$task = 'QwenFreeGateway'
$path = [Environment]::GetEnvironmentVariable('Path', 'User')
$parts = $path -split ';' | Where-Object { $_ -and $_ -ne $bin }

if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $task
    Unregister-ScheduledTask -TaskName $task -Confirm:$false
    # Stopping the task can leave its child running: stop only our own gateway.
    Get-CimInstance Win32_Process -Filter "Name='pythonw.exe'" |
        Where-Object { $_.CommandLine -like "*$dst\gateway.py*" } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}
if ($Uninstall) {
    [Environment]::SetEnvironmentVariable('Path', ($parts -join ';'), 'User')
    "Removed auto-start and the ai command. Your key and files remain in $dst"
    return
}

New-Item -ItemType Directory -Force $bin | Out-Null
Copy-Item "$src\gateway.py", "$src\providers.json", "$src\ai.py", "$src\dashboard.html", "$src\APPS.md" $dst -Force
if (-not (Test-Path "$dst\.env")) { Copy-Item "$src\.env.example" "$dst\.env" }

$python = (Get-Command python).Source
$pythonw = Join-Path (Split-Path $python) 'pythonw.exe'
Set-Content "$bin\ai.cmd" "@`"$python`" `"%~dp0..\ai.py`" %*" -Encoding ascii
[Environment]::SetEnvironmentVariable('Path', (($parts + $bin) -join ';'), 'User')

# The supervisor restarts a crashed gateway in about a second. Every minute while you are
# logged on, Windows starts the supervisor again if it is not running.
$action = New-ScheduledTaskAction -Execute $pythonw -Argument "`"$dst\gateway.py`" --supervise --log" -WorkingDirectory $dst
$every = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 1)
$set = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
Register-ScheduledTask -TaskName $task -Action $action -Trigger $every -Settings $set `
    -Description 'Local gateway for free Qwen models' | Out-Null
Start-ScheduledTask -TaskName $task

& $python "$src\configure_tools.py"
"Installed. Open a new terminal and type: ai hello   (dashboard: ai ui)"
