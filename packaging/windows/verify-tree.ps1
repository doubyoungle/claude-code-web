# Test fixture only. Hold process handles before triggering shutdown so the
# assertions cover the original tree even if Windows reuses a PID.
$ErrorActionPreference = 'Stop'
$action = $env:CCW_ACTION
$table = @{}
Get-CimInstance Win32_Process -Property @('Name', 'ProcessId', 'ParentProcessId') | ForEach-Object {
    $table[[int]$_.ProcessId] = $_
}
function Open-FixtureProcess([int]$number, [string[]]$names) {
    $row = $table[$number]
    if (!$row -or $names -notcontains $row.Name) { throw "Unexpected process $number ($($row.Name)), expected $names" }
    $proc = [Diagnostics.Process]::GetProcessById($number)
    [void]$proc.Handle
    if ($proc.HasExited -or ($proc.ProcessName + '.exe') -ne $row.Name) { throw "Process changed $number" }
    return $proc
}

$task = Open-FixtureProcess $env:CCW_TASK 'powershell.exe'
$shell = Open-FixtureProcess ($table[$task.Id].ParentProcessId) @('pwsh.exe', 'powershell.exe')
$guard = Open-FixtureProcess ($table[$shell.Id].ParentProcessId) 'TerminalHost.exe'
$server = Open-FixtureProcess ($table[$guard.Id].ParentProcessId) 'node.exe'
$tray = Open-FixtureProcess ($table[$server.Id].ParentProcessId) @('Claude Code Web.exe', 'TrayTest.exe')
if ($server.Id -ne [int]$env:CCW_SERVER -or $tray.Id -ne [int]$env:CCW_TRAY) {
    throw 'The PTY does not belong to the fixture launcher'
}
$tree = @($server, $guard, $shell, $task)
foreach ($proc in @($tray) + $tree) {
    if ($proc.HasExited) { throw "Exited before $action $($proc.Id)" }
    Write-Output "$action $($proc.ProcessName) PID=$($proc.Id) parent=$($table[$proc.Id].ParentProcessId)"
}
try {
    if ($action -eq 'kill-tray') { $tray.Kill() }
    elseif ($action -eq 'kill-server') { $server.Kill() }
    elseif (@('stop','quit') -contains $action -and $tray.ProcessName -eq 'TrayTest') {
        $path = Join-Path $env:LOCALAPPDATA 'tray-command.txt'
        [IO.File]::WriteAllText("$path.tmp", $action)
        [IO.File]::Move("$path.tmp", $path)
    }
    else { throw "Unexpected shutdown action $action" }

    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    do {
        $alive = @($tree | Where-Object { !$_.HasExited })
        if (!$alive.Count) { break }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($alive.Count) { throw "$action left live PIDs $($alive.Id)" }
    if ($action -eq 'quit' -or $action -eq 'kill-tray') {
        if (!$tray.WaitForExit(5000)) { throw "$action did not exit the tray" }
    } elseif ($tray.HasExited) { throw "$action unexpectedly exited the tray" }
    Write-Output "$action retired server, terminal host, shell and foreground task"
} finally {
    # Failure cleanup is constrained to the already verified processes.
    foreach ($proc in $tree) {
        if (!$proc.HasExited) { try { $proc.Kill() } catch {} }
        $proc.Dispose()
    }
    $tray.Dispose()
}
