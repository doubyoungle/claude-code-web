# W06 only. Keep the original process handles open across a menu operation.
$ErrorActionPreference = 'Stop'
$action = $env:CCW_ACTION
if ($action -notin @('stop', 'quit')) { throw 'Unexpected idle menu action' }
$tray = [Diagnostics.Process]::GetProcessById([int]$env:CCW_TRAY)
$server = [Diagnostics.Process]::GetProcessById([int]$env:CCW_SERVER)
try {
    [void]$tray.Handle
    [void]$server.Handle
    $owner = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $server.Id)
    if ($tray.ProcessName -ne 'TrayTest' -or $server.ProcessName -ne 'node' -or
        $owner.ParentProcessId -ne $tray.Id -or $tray.HasExited -or $server.HasExited) {
        throw 'Unexpected idle tray or server process'
    }
    $path = Join-Path $env:LOCALAPPDATA 'tray-command.txt'
    [IO.File]::WriteAllText("$path.tmp", $action)
    [IO.File]::Move("$path.tmp", $path)
    if (!$server.WaitForExit(15000)) { throw "W06 $action left the server running" }
    if ($action -eq 'quit') {
        if (!$tray.WaitForExit(5000)) { throw 'W06 quit left the tray running' }
    } elseif ($tray.HasExited) { throw 'W06 stop exited the tray' }
    Write-Output "W06 $action tray=$($tray.Id) retired server=$($server.Id)"
} finally {
    $tray.Dispose()
    $server.Dispose()
}
