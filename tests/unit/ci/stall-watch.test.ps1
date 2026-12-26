# Tests which processes stall-watch.ps1 counts and stops by its Windows rules, with real ones, and that
# it outlives a count it cannot read. The launcher workflow runs it on Windows, where it reads the real
# process list. It also runs on Linux, with a list made from /proc, which the watchdog takes because
# this file has a function Get-CimInstance.
#
#   pwsh -NoProfile -File tests/unit/ci/stall-watch.test.ps1 [-Watchdog SCRIPT] [-Case NAME,NAME...]
#
# Every case runs a step whose command starts a middle process, which starts two grandchildren and
# ends once a poll has seen them. What the first grandchild then does depends on the case:
# - *-work: it works before each of the next polls, for more polls than a stall takes
# - *-reused-*-work: the same, but its number was an earlier process's until the last poll before a
#   stall, and only its own work, counted from zero, can prevent that stall
# - *-late-child: it starts a process of its own, and in the drain it then ends
# In stall-long-line the command's last line has 100000 characters.
# Every wait is for an event, so a slow machine only makes it longer. One that never comes stops the
# output, and the watchdog around this test ends it as a stall.
param([string]$Role = 'test', [string]$Box, [string]$Case, [string]$Watchdog = "$PSScriptRoot/../../../.github/scripts/stall-watch.ps1")
$ErrorActionPreference = 'Stop'
# Four polls without progress are a stall. The *-work cases run an outside tool, whose work is progress; in all others the step
# is our own code, so that the little CPU that an idle pwsh uses is none.
# timing: allow -- how often the watchdog looks, and windows it counts in looks, not by a clock
$limits = @{ STALL_POLL_S = '0.5'; STALL_S = '2'; STALL_DRAIN_S = '2' }
$stallPolls = [double]$limits.STALL_S / [double]$limits.STALL_POLL_S
$workTurns = 8
$longLine = 'its start ' + 'x' * 99990

function Write-Flag([string]$name, [string]$text) {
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
# A running process by its number. The open handle tells it from a later one with that number
function Get-Running([string]$id) {
    $p = [System.Diagnostics.Process]::GetProcessById([int]$id)
    if (-not $p.SafeHandle) { throw "process $id cannot be opened" }
    $p
}
# Starts this file again, as one of the processes below
function Invoke-Role([string]$role, [hashtable]$settings = @{}) {
    $psi = [System.Diagnostics.ProcessStartInfo]::new([Environment]::ProcessPath)
    foreach ($a in '-NoProfile', '-File', $PSCommandPath, '-Role', $role, '-Box', $Box, '-Case', $Case, '-Watchdog', $Watchdog) { $psi.ArgumentList.Add($a) }
    foreach ($name in $settings.Keys) { $psi.Environment[$name] = $settings[$name] }
    [System.Diagnostics.Process]::Start($psi)
}

if ($Role -eq 'command') {
    Write-Flag command $PID
    (Invoke-Role middle).WaitForExit()
    Write-Flag orphaned ''
    if ($Case -eq 'stall-long-line') { [Console]::Out.WriteLine($longLine) }
    if ($Case -like 'stall*') { Wait-Flag }
    if ($Case -like '*-work') { Wait-Flag worked }
    exit 5
}
if ($Role -eq 'middle') {
    Write-Flag middle $PID
    $two = (Invoke-Role first), (Invoke-Role idle)
    Write-Flag grandchildren "$($two.Id)"
    Wait-Flag seen
    exit
}
if ($Role -eq 'first') {
    if ($Case -like '*-work') {
        foreach ($turn in 1..$workTurns) {
            Wait-Flag "turn$turn"
            if ($Case -like '*-io-work') {
                [System.IO.File]::WriteAllBytes("$Box/data", [byte[]]::new(2MB))
            } else {
                # timing: allow -- an amount of work, not a time
                $enough = [System.Diagnostics.Process]::GetCurrentProcess().TotalProcessorTime.TotalSeconds + 0.2
                while ([System.Diagnostics.Process]::GetCurrentProcess().TotalProcessorTime.TotalSeconds -lt $enough) { }
            }
            Write-Flag "done$turn" ''
        }
        Write-Flag worked ''
    }
    if ($Case -like '*-late-child') {
        Wait-Flag orphaned
        # In the drain only its polls can see the late child
        if ($Case -like 'drain*') { Wait-Flag drained }
        Write-Flag late (Invoke-Role idle).Id
        if ($Case -like 'drain*') { Wait-Flag saw-late; exit }
    }
    Wait-Flag
}
if ($Role -eq 'idle') { Wait-Flag }

# Runs the watchdog with stand-ins for the commands it reads and stops processes with. It finds them
# because a script sees the functions of the one that calls it, before any command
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
                    # Another user's cannot be read, and only this test's matter
                    $io = if ($command.Contains($Box)) { [System.IO.File]::ReadAllText("$dir/io") } else { '' }
                } catch {
                    # One that has ended is not listed. With one that is there and cannot be read, the list is unknown
                    $now = ''
                    try { $now = [System.IO.File]::ReadAllText("$dir/stat") } catch { $null = $_ }
                    if ([System.IO.Directory]::Exists($dir) -and $now -notmatch '^\d+ \((?s:.*)\) [ZX]') { throw }
                    continue
                }
                $f = ($stat -replace '^.*\) ').Split(' ')
                if ($f[0] -in 'Z', 'X') { continue }
                $key = "$id/$($f[19])"
                if (-not $state.Parents[$key]) { $state.Parents[$key] = [int]$f[1] }
                $born = $state.Boot.AddTicks(100000 * [long]$f[19])
                [pscustomobject]@{
                    ProcessId = $id; ParentProcessId = $state.Parents[$key]; CommandLine = $command
                    Name = $stat -replace '(?s)^\d+ \((.*)\) .*$', '$1'; CreationDate = $born.AddTicks(-($born.Ticks % 10))
                    KernelModeTime = 100000 * [long]$f[12]; UserModeTime = 100000 * [long]$f[11]; OtherTransferCount = 0
                    ReadTransferCount = [long][regex]::Match($io, 'rchar: (\d+)').Groups[1].Value
                    WriteTransferCount = [long][regex]::Match($io, 'wchar: (\d+)').Groups[1].Value
                }
            }
        }
    }
    # Holds a poll back until what the case is about has happened
    function Wait-Turn {
        if (-not $state.Polled) {
            # Until this test holds the grandchildren
            Wait-Flag held
            $state.Command = Get-Running (Get-Flag command)
            $state.First = Get-Running (-split (Get-Flag grandchildren))[0]
            return
        }
        Wait-Flag orphaned
        if ($Case -like '*-work') {
            # The first grandchild works before each poll, unless it was stopped
            if ($state.Turn -ge $workTurns) { $state.Command.WaitForExit(); return }
            if ($state.First.HasExited) { return }
            $state.Turn++
            Write-Flag "turn$($state.Turn)" ''
            while (-not (Test-Path "$Box/done$($state.Turn)") -and -not $state.First.HasExited) { Start-Sleep -Milliseconds 100 }
        }
        if ($Case -eq 'stall-late-child') { Wait-Flag held-late }
        if ($Case -eq 'drain-late-child' -and $state.Command.HasExited) {
            # The first poll of the drain sees the late child, and by the next its parent has ended
            if ($state.SawLate) { $state.First.WaitForExit(); return }
            Write-Flag drained ''
            Wait-Flag held-late
            $state.SawLate = $true
        }
    }
    # The process list as it is, but in the *-work cases with only the first grandchild's work, and of
    # that only the kind the case is about. No system can be made to use a number again, so for
    # *-reused-*-work the list first shows an earlier child of the command with the first grandchild's
    # number, which had done far more and is idle.
    # For the control it says that these numbers were used again:
    # - stranger 1 is a child of an earlier process that had the command's number
    # - stranger 2 is a child of an earlier process that had the middle one's number
    # - stranger 3 got the number of a process of the step, right after the watchdog's first look at
    #   what there is to stop: up to then the list shows that process
    # - stranger 4 got the number of a process of the step, right after the first poll
    # - stranger 5 is a child of stranger 4
    # - stranger 6 is a child of an earlier process that had the first grandchild's number
    function Get-CimInstance {
        [Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidOverwritingBuiltInCmdlets', '', Justification='TEST-ONLY: supplies the process list that the Windows rules read, so that they also run on Linux.')]
        param()
        Wait-Turn
        # What the watchdog has said when its stop begins
        if (-not (Test-Path "$Box/said-before") -and (Get-PSCallStack).Command -contains 'Stop-Step') {
            $from = [System.IO.StreamReader]::new([System.IO.FileStream]::new("$Box/output", 'Open', 'Read', 'ReadWrite'))
            try { Write-Flag said-before $from.ReadToEnd() } finally { $from.Dispose() }
        }
        $all = @(Get-AllProcesses @args)
        # What the real list holds can only be read, so what is changed is a copy
        $fields = 'ProcessId', 'ParentProcessId', 'Name', 'CommandLine', 'KernelModeTime', 'UserModeTime', 'ReadTransferCount', 'WriteTransferCount', 'OtherTransferCount', 'CreationDate'
        $command = [int](Get-Flag command)
        $state.CommandBorn ??= ($all | Where-Object ProcessId -EQ $command).CreationDate
        if ($Case -like '*-work') {
            $others = "$command", (Get-Flag middle), (-split (Get-Flag grandchildren))[1]
            $all = foreach ($p in $all) {
                if ("$($p.ProcessId)" -in $others) {
                    # Counters that stay at 0: one that is missing would be unknown
                    $p = $p | Select-Object $fields
                    $p.KernelModeTime = $p.UserModeTime = $p.ReadTransferCount = $p.WriteTransferCount = $p.OtherTransferCount = 0
                } elseif ($p.ProcessId -eq $state.First.Id) {
                    $p = $p | Select-Object $fields
                    if ($Case -like '*-io-work') { $p.KernelModeTime = $p.UserModeTime = 0 }
                    else { $p.ReadTransferCount = $p.WriteTransferCount = $p.OtherTransferCount = 0 }
                }
                if ($Case -like '*-reused-*' -and $p.ProcessId -eq $state.First.Id) {
                    $p = $p | Select-Object $fields
                    $p.ParentProcessId = $command
                    if ($state.Turn -lt $stallPolls) {
                        $p.CreationDate = $state.CommandBorn
                        $p.KernelModeTime = 1e10
                        $p.WriteTransferCount = 1GB
                        $p.UserModeTime = $p.ReadTransferCount = $p.OtherTransferCount = 0
                    }
                }
                $p
            }
        }
        if ($Case -like '*control') {
            $strangers = -split (Get-Flag strangers)
            $middle = [int](Get-Flag middle)
            $all = foreach ($p in $all) {
                $n = [array]::IndexOf($strangers, "$($p.ProcessId)")
                if ($n -lt 0) { $p; continue }
                $p = $p | Select-Object $fields
                if ($n -eq 0) { $p.ParentProcessId = $command }
                if ($n -eq 1) { $p.ParentProcessId = $middle }
                if (($n -eq 2 -and -not $state.Stopping) -or ($n -eq 3 -and -not $state.Polled)) {
                    $p.ParentProcessId = $command
                    $p.CreationDate = $state.CommandBorn
                }
                if ($n -eq 4) { $p.ParentProcessId = [int]$strangers[3] }
                if ($n -eq 5) { $p.ParentProcessId = $state.First.Id }
                $p
            }
            if ((Get-PSCallStack).Command -contains 'Stop-Step') { $state.Stopping = $true }
        }
        if (-not $state.Polled) {
            $state.Polled = $true
            Write-Flag seen ''
        }
        if ($state.SawLate -and -not (Test-Path "$Box/saw-late")) { Write-Flag saw-late '' }
        $all
    }
    # The first grandchild may not be stopped, as if it was another user's
    if ($Case -like '*refused') {
        Set-Item Function:Stop-Process {
            param($InputObject, [switch]$Force)
            if ($InputObject.Id -eq [int](-split (Get-Flag grandchildren))[0]) {
                [System.IO.File]::WriteAllText("$Box/refused", '')
                throw 'Access is denied'
            }
            Microsoft.PowerShell.Management\Stop-Process -InputObject $InputObject -Force:$Force
        }
    }
    # A network adapter that has received 1 MiB more at each reading. The first reading fails in the
    # *-uncounted-start cases, the next two in *-uncounted-later, and all in *-uncounted. In
    # *-uncounted-later there is also one before it that can never be read. The watchdog reads the
    # adapters without a command, so that call is replaced in a copy of it
    if ($Case -like '*-uncounted*') {
        function Get-Adapters {
            $state.Reading++
            $reading = $state.Reading
            [System.IO.File]::WriteAllText("$Box/readings", "$reading")
            if (($Case -like '*-start' -and $reading -eq 1) -or ($Case -like '*-later' -and $reading -eq 2) -or $Case -like '*-uncounted') {
                throw 'An invalid IP address was specified'
            }
            foreach ($id in $(if ($Case -like '*-later') { 'broken' }), 'good' | Where-Object { $_ }) {
                $adapter = [pscustomobject]@{ Id = $id; NetworkInterfaceType = 'Ethernet'; Reading = $reading }
                $adapter | Add-Member ScriptMethod GetIPStatistics {
                    if ($this.Id -eq 'broken' -or ($Case -like '*-later' -and $this.Reading -eq 3)) { throw 'The adapter is gone' }
                    @{ BytesReceived = 1GB + $this.Reading * 1MB }
                }
                $adapter
            }
        }
        $call = '[System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()'
        $parts = [System.IO.File]::ReadAllText($Watchdog) -split [regex]::Escape($call)
        if ($parts.Count -ne 2) { throw 'the watchdog does not read the adapters in one place' }
        $Watchdog = "$Box/stall-watch.ps1"
        [System.IO.File]::WriteAllText("$Box/stall-watch.ps1", $parts -join '(Get-Adapters)')
    }
    # To a file: a process that is left could hold a pipe open. This also keeps its messages from
    # becoming annotations of the workflow run
    $file = [System.IO.StreamWriter]::new("$Box/output")
    $file.AutoFlush = $true
    [Console]::SetOut($file)
    [Console]::SetError($file)
    $command = '--kind', $(if ($Case -like '*-work') { 'outside' } else { 'own' }), 'probe', [Environment]::ProcessPath, '-NoProfile', '-File', $PSCommandPath, '-Role', 'command', '-Box', $Box, '-Case', $Case
    & $Watchdog @command
    $file.Dispose()
    exit $LASTEXITCODE
}

function Assert([bool]$ok, [string]$what) { if (-not $ok) { throw "not so: $what" } }
# Has it ended? On Linux it then stays in the list as a zombie until its parent takes note. An entry that is there and
# cannot be read says nothing, so that fails the case
function Test-Ended([System.Diagnostics.Process]$p) {
    if ($p.HasExited) { return $true }
    if ($IsWindows) { return $false }
    try { [System.IO.File]::ReadAllText("/proc/$($p.Id)/stat") -match '^\d+ \((?s:.*)\) [ZX]' }
    catch { if ([System.IO.Directory]::Exists("/proc/$($p.Id)")) { throw "process $($p.Id) is there and cannot be read: $($_.Exception.Message)" }; $true }
}
# Waits for a flag that a process of the step sets
function Wait-Step([string]$name) {
    while (-not (Test-Path "$Box/$name")) {
        Assert (-not $watch.HasExited) "the watchdog runs until '$name' is there"
        Start-Sleep -Milliseconds 100
    }
}

function Test-Case {
    $all = @()
    try {
        $strangers = @()
        if ($Case -like '*control') {
            $strangers = 1..6 | ForEach-Object { Invoke-Role idle }
            Write-Flag strangers "$($strangers.Id)"
        }
        $all += $strangers
        $settings = $limits.Clone()
        $watch = Invoke-Role watchdog $settings
        $all += $watch
        Wait-Step grandchildren
        $grandchildren = -split (Get-Flag grandchildren) | ForEach-Object { Get-Running $_ }
        Assert ($grandchildren.Count -eq 2) 'two grandchildren run'
        $all += $grandchildren
        Write-Flag held ''
        if ($Case -like '*-late-child') {
            Wait-Step late
            $late = Get-Running (Get-Flag late)
            $all += $late
            Write-Flag held-late ''
        }
        $watch.WaitForExit()

        $output = Get-Flag output
        Assert (Test-Path "$Box/orphaned") 'the middle process ended'
        if ($Case -like 'stall*') {
            Assert ($output -match '(?m)^::error title=probe stalled::') 'the step stalled'
            Assert ($watch.ExitCode -eq 124) "the exit code is 124, not $($watch.ExitCode)"
            # An output that nobody reads would hold up a stop that comes after a line
            $before = Get-Flag said-before
            Assert ($before -notmatch 'title=probe stalled::|HANG RECORD') 'nothing of the record is printed before the stop'
            $record = [regex]::Match($output, '(?s)===== HANG RECORD: probe =====(.*)===== END HANG RECORD =====').Groups[1].Value -split '\r?\n'
            $tree = @($record | Select-Object -Skip (1 + [array]::IndexOf($record, '----- process tree -----')))
            Assert (@($tree -match "^ *$(Get-Flag command) ppid ").Count -eq 1) "the tree in the record names the command, as it was before the stop: $($tree -join ' | ')"
            if ($Case -eq 'stall-long-line') {
                Assert (@($record | Where-Object { $_.Length -gt 500 }).Count -eq 0) 'no line of the record has more than 500 characters'
                Assert ($longLine.Substring(0, 500) -cin $record) 'the record has the start of the long line'
                Assert ($longLine -cin ($output -split '\r?\n')) 'the output has the long line whole'
            }
        } else {
            Assert ($output -match '(?m)^::notice title=probe leftovers::') 'the output stayed open'
            Assert ($watch.ExitCode -eq 5) "the exit code is 5, not $($watch.ExitCode)"
        }
        $named = [regex]::Match($output, '(?m)^::error title=probe stop::this user may not kill it, end not proven: 1 process\(es\): (.*?)\r?$').Groups[1].Value
        if ($Case -like '*refused') {
            Assert (Test-Path "$Box/refused") 'the watchdog tried to stop the first grandchild'
            Assert ($named -match "^$($grandchildren[0].Id) pwsh(\.exe)? \(start \d+\)$") "the first grandchild alone is named, not '$named'"
            Assert (-not $grandchildren[0].HasExited) 'the first grandchild still runs'
        } else {
            Assert ($output -notmatch 'not proven') 'the end of the step is proven'
            Assert ($output -notmatch 'could not (always )?be read') 'the process list could be read'
            Assert (Test-Ended $grandchildren[0]) 'the first grandchild has ended'
        }
        Assert (Test-Ended $grandchildren[1]) 'the second grandchild has ended'
        if ($Case -like '*-late-child') { Assert (Test-Ended $late) 'the late child has ended' }
        if ($Case -like '*-work') { Assert (Test-Path "$Box/worked") 'the first grandchild did all its work' }
        if ($Case -like '*-uncounted*') {
            $count = [int](Get-Flag readings)
            $failed = switch -Wildcard ($Case) { '*-start' { 1 } '*-later' { 2, 3 } default { 1..$count } }
            $good = @(1..$count | Where-Object { $_ -notin $failed })
            $expected = if ($good.Count -lt 2) { 'an unknown amount' } else { 'at least {0:0.0} MiB' -f ($good[-1] - $good[0]) }
            $said = [regex]::Match($output, '(?m)^::notice title=probe duration::.*the runner received ([^;\r\n]*)').Groups[1].Value
            Assert ($said -eq $expected) "the notice says '$expected' for $count readings, not '$said'"
        }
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

$cases = 'stall', 'drain', 'stall-control', 'drain-control', 'stall-refused', 'drain-refused',
    'drain-cpu-work', 'drain-io-work', 'drain-reused-cpu-work', 'drain-reused-io-work', 'stall-late-child', 'drain-late-child',
    'stall-uncounted-start', 'drain-uncounted-start', 'stall-uncounted-later', 'drain-uncounted-later', 'drain-uncounted', 'stall-long-line'
if ($Case) {
    $chosen = $Case -split ','
    $unknown = @($chosen | Where-Object { $_ -notin $cases })
    if ($unknown) { throw "no such case: $unknown" }
    $cases = $chosen
}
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
