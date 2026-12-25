# Tests which processes stall-watch.ps1 stops, with real ones. The launcher workflow runs it on
# Windows, where it reads the real process list. It also runs on Linux, with a list made from /proc.
#
#   pwsh -NoProfile -File tests/unit/ci/stall-watch.test.ps1 [-Watchdog SCRIPT]
#
# Every case runs a step whose command starts a middle process, which starts two grandchildren and
# ends once a poll has seen them. Every wait is for an event, so a slow machine only makes it longer.
# One that never comes stops the output, and the watchdog around this test ends it as a stall.
param([string]$Role = 'test', [string]$Box, [string]$Case, [string]$Watchdog = "$PSScriptRoot/../../../.github/scripts/stall-watch.ps1")
$ErrorActionPreference = 'Stop'

function Set-Flag([string]$name, [string]$text) {
    [System.IO.File]::WriteAllText("$Box/$name.new", $text)
    [System.IO.File]::Move("$Box/$name.new", "$Box/$name")
}
function Get-Flag([string]$name) { [System.IO.File]::ReadAllText("$Box/$name") }
# Waits for a flag of this case. With no name it ends only when the case's folder is removed
function Wait-Flag([string]$name) {
    while (-not ($name -and (Test-Path "$Box/$name"))) {
        if (-not (Test-Path $Box)) { exit 3 }
        Start-Sleep -Milliseconds 100
    }
}
# Starts this file again, as one of the processes below
function Start-Role([string]$role, [hashtable]$settings = @{}) {
    $psi = [System.Diagnostics.ProcessStartInfo]::new([Environment]::ProcessPath)
    foreach ($a in '-NoProfile', '-File', $PSCommandPath, '-Role', $role, '-Box', $Box, '-Case', $Case, '-Watchdog', $Watchdog) { $psi.ArgumentList.Add($a) }
    foreach ($name in $settings.Keys) { $psi.Environment[$name] = $settings[$name] }
    [System.Diagnostics.Process]::Start($psi)
}

if ($Role -eq 'command') {
    Set-Flag command $PID
    (Start-Role middle).WaitForExit()
    Set-Flag orphaned ''
    if ($Case -like 'stall*') { Wait-Flag }
    exit 5
}
if ($Role -eq 'middle') {
    Set-Flag middle $PID
    $two = (Start-Role idle), (Start-Role idle)
    Set-Flag grandchildren "$($two.Id)"
    Wait-Flag seen
    exit
}
if ($Role -eq 'idle') { Wait-Flag }

# Runs the watchdog with stand-ins for the two commands it reads and stops processes with. It finds
# them because a script sees the functions of the one that calls it, before any command
if ($Role -eq 'watchdog') {
    $state = @{ Parents = @{} }
    if ($IsWindows) {
        function Get-AllProcesses { CimCmdlets\Get-CimInstance @args }
    } else {
        # As on Windows, a process keeps the number of its first parent, and its start time has whole
        # microseconds. /proc gives it in hundredths of a second (100000 ticks) since the machine started
        $own = ([System.IO.File]::ReadAllText("/proc/$PID/stat") -replace '^.*\) ').Split(' ')[19]
        $state.Boot = [System.Diagnostics.Process]::GetCurrentProcess().StartTime.AddTicks(-100000 * [long]$own)
        function Get-AllProcesses {
            foreach ($dir in [System.IO.Directory]::GetDirectories('/proc')) {
                $id = 0
                if (-not [int]::TryParse([System.IO.Path]::GetFileName($dir), [ref]$id)) { continue }
                try {
                    $stat = [System.IO.File]::ReadAllText("$dir/stat")
                    $command = [System.IO.File]::ReadAllText("$dir/cmdline").Replace("`0", ' ')
                } catch { continue }
                $f = ($stat -replace '^.*\) ').Split(' ')
                if ($f[0] -in 'Z', 'X') { continue }
                $key = "$id/$($f[19])"
                if (-not $state.Parents[$key]) { $state.Parents[$key] = [int]$f[1] }
                $born = $state.Boot.AddTicks(100000 * [long]$f[19])
                [pscustomobject]@{
                    ProcessId = $id; ParentProcessId = $state.Parents[$key]; CommandLine = $command
                    Name = $stat -replace '(?s)^\d+ \((.*)\) .*$', '$1'; CreationDate = $born.AddTicks(-($born.Ticks % 10))
                    KernelModeTime = 0; UserModeTime = 0; ReadTransferCount = 0; WriteTransferCount = 0; OtherTransferCount = 0
                }
            }
        }
    }
    # The process list as it is, but the first poll waits until this test holds the grandchildren,
    # and the second until their parent has ended. No system can be made to use a number again, so
    # for the control the list says that it did:
    # - stranger 1 is a child of an earlier process that had the command's number
    # - stranger 2 is a child of an earlier process that had the middle one's number
    # - stranger 3 got the number of a process of the step, right after the watchdog's first look at
    #   what there is to stop: up to then the list shows that process
    function Get-CimInstance {
        Wait-Flag $(if ($state.Polled) { 'orphaned' } else { 'held' })
        $all = @(Get-AllProcesses @args)
        if ($Case -like '*control') {
            $strangers = -split (Get-Flag strangers)
            $command = [int](Get-Flag command)
            $middle = [int](Get-Flag middle)
            $state.CommandBorn ??= ($all | Where-Object ProcessId -EQ $command).CreationDate
            $all = foreach ($p in $all) {
                $n = [array]::IndexOf($strangers, "$($p.ProcessId)")
                if ($n -lt 0) { $p; continue }
                # What the real list holds can only be read
                $p = $p | Select-Object ProcessId, ParentProcessId, Name, CommandLine, KernelModeTime, UserModeTime, ReadTransferCount, WriteTransferCount, OtherTransferCount, CreationDate
                if ($n -eq 0) { $p.ParentProcessId = $command }
                if ($n -eq 1) { $p.ParentProcessId = $middle }
                if ($n -eq 2 -and -not $state.Stopping) { $p.ParentProcessId = $command; $p.CreationDate = $state.CommandBorn }
                $p
            }
            # Only the look for what there is to stop asks for no parents
            if ($args[-1] -notcontains 'ParentProcessId') { $state.Stopping = $true }
        }
        if (-not $state.Polled) {
            $state.Polled = $true
            Set-Flag seen ''
        }
        $all
    }
    # The first grandchild may not be stopped, as if it was another user's
    if ($Case -like '*refused') {
        function Stop-Process {
            param($InputObject, [switch]$Force)
            if ($InputObject.Id -eq [int](-split (Get-Flag grandchildren))[0]) {
                [System.IO.File]::WriteAllText("$Box/refused", '')
                throw 'Access is denied'
            }
            Microsoft.PowerShell.Management\Stop-Process -InputObject $InputObject -Force:$Force
        }
    }
    # To a file: a process that is left could hold a pipe open. This also keeps its messages from
    # becoming annotations of the workflow run
    $file = [System.IO.StreamWriter]::new("$Box/output")
    $file.AutoFlush = $true
    [Console]::SetOut($file)
    [Console]::SetError($file)
    $command = 'probe', [Environment]::ProcessPath, '-NoProfile', '-File', $PSCommandPath, '-Role', 'command', '-Box', $Box, '-Case', $Case
    & $Watchdog @command
    $file.Dispose()
    exit $LASTEXITCODE
}

function Assert([bool]$ok, [string]$what) { if (-not $ok) { throw "not so: $what" } }

function Test-Case {
    $all = @()
    try {
        $strangers = @()
        if ($Case -like '*control') {
            $strangers = (Start-Role idle), (Start-Role idle), (Start-Role idle)
            Set-Flag strangers "$($strangers.Id)"
        }
        $all += $strangers
        # timing: allow -- how often it looks, and must-time-out rows: nothing is ever progress here
        $limits = @{ STALL_POLL_S = '0.5'; STALL_S = '2'; STALL_DRAIN_S = '2'; STALL_CPU_S = '1000000'; STALL_IO_MIB = '1000000' }
        $watch = Start-Role watchdog $limits
        $all += $watch
        while (-not (Test-Path "$Box/grandchildren")) {
            Assert (-not $watch.HasExited) 'the watchdog runs until the grandchildren are up'
            Start-Sleep -Milliseconds 100
        }
        # From here on an open handle tells each grandchild from a later process with its number
        $grandchildren = -split (Get-Flag grandchildren) | ForEach-Object { [System.Diagnostics.Process]::GetProcessById([int]$_) }
        Assert ($grandchildren.Count -eq 2 -and @($grandchildren.SafeHandle).Count -eq 2) 'two grandchildren run'
        $all += $grandchildren
        Set-Flag held ''
        $watch.WaitForExit()

        $output = Get-Flag output
        Assert (Test-Path "$Box/orphaned") 'the middle process ended'
        if ($Case -like 'stall*') {
            Assert ($output -match '(?m)^::error title=probe stalled::') 'the step stalled'
            Assert ($watch.ExitCode -eq 124) "the exit code is 124, not $($watch.ExitCode)"
        } else {
            Assert ($output -match '(?m)^::notice title=probe leftovers::') 'the output stayed open'
            Assert ($watch.ExitCode -eq 5) "the exit code is 5, not $($watch.ExitCode)"
        }
        $named = [regex]::Match($output, '(?m)^::warning title=probe still running::not stopped: (.*?)\r?$').Groups[1].Value
        if ($Case -like '*refused') {
            Assert (Test-Path "$Box/refused") 'the watchdog tried to stop the first grandchild'
            Assert ($named -match "^$($grandchildren[0].Id) pwsh(\.exe)?$") "the first grandchild alone is named, not '$named'"
            Assert (-not $grandchildren[0].HasExited) 'the first grandchild still runs'
        } else {
            Assert (-not $named) "nothing is left, but it named '$named'"
            Assert ($output -notmatch 'could not be read') 'the process list could be read'
            $grandchildren[0].WaitForExit()
        }
        # One that was neither stopped nor named never ends, and the watchdog around this test ends it
        $grandchildren[1].WaitForExit()
        for ($n = 0; $n -lt $strangers.Count; $n++) { Assert (-not $strangers[$n].HasExited) "stranger $($n + 1) still runs" }
    } catch {
        # Not at the start of a line, where the runner would take a message as its own
        if (Test-Path "$Box/output") { (Get-Flag output) -split '\r?\n' | ForEach-Object { Write-Host "    | $_" } }
        throw
    } finally {
        # Every process of the case ends when its folder is gone
        Remove-Item $Box -Recurse -Force
        foreach ($p in $all) { $p.WaitForExit() }
    }
}

$cases = 'stall', 'drain', 'stall-control', 'drain-control', 'stall-refused', 'drain-refused'
# Windows always sets it
$env:TEMP ??= '/tmp'
$passed = 0
foreach ($Case in $cases) {
    $Box = Join-Path $env:TEMP "stall-watch-$([guid]::NewGuid())"
    [void](New-Item -ItemType Directory $Box)
    try {
        Test-Case
        $passed++
        Write-Host "passed: $Case"
    } catch {
        Write-Host "FAILED: $Case -- $($_.Exception.Message)"
    }
}
Write-Host "$passed passed, $($cases.Count - $passed) failed, 0 skipped"
if ($passed -ne $cases.Count) { exit 1 }
