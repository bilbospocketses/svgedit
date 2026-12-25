# The Windows twin of stall-watch.sh: runs a CI step's command and stops it only when it stops
# making progress, never for taking long. See stall-watch.sh for why, and for the rule both share.
#
#   pwsh -NoProfile -File .github/scripts/stall-watch.ps1 NAME COMMAND [ARGS...]
#
# It has no param() block on purpose: with one, PowerShell would bind the command's own switches
# (cmake's -B, -G, -D...) to this script's parameters. Every argument arrives untouched in $args.
# Unlike stall-watch.sh it keeps no log file: no Windows step needs one.
#
# Progress is a new line of output, or the step's own processes (see below) doing at least
# STALL_IO_MIB MiB of I/O (default 4) or using at least STALL_CPU_S seconds of CPU (default 60)
# since the last line or the last such crossing. The runner's received bytes do not count: a Windows runner receives about 40 KiB/s in the background (PR #64's
# Build step: 1.4 MiB in 35 s, downloading nothing), which would make a hang look like progress.
# A download still counts, as the bytes it writes: curl saving a file at 1 MB/s showed 1.2 MB of
# writes a second and almost no CPU. The bars sit far above what an idle process left in the
# tree accrues: an idle pwsh measured 0.17 s of CPU and 9.5 KiB of I/O in 120 s, so 1.7 s and
# 0.1 MiB in a 20-minute window, while any real compile passes 60 CPU-seconds in about a minute.
# A process that starts and ends between two polls is not seen; its parent's work still is.
# With none of the three for STALL_MIN minutes (default 20), the step has stalled: it prints a
# hang record (what was running, how long, when the last line came, the last lines and the
# step's processes), kills those processes and exits 124. Otherwise it exits with the command's
# own exit code. Quiet time is counted in polls, as in stall-watch.sh: each poll without progress
# adds the poll interval, so a clock that is set, or a machine that sleeps, adds no quiet time.
#
# The step's processes are the command, each process that an earlier poll saw in the step, and all
# that these start. One whose parent has ended thus still belongs to the step: its work counts, and
# what it starts is found. Its start time tells it from a later process with its number, which is
# never counted or killed.
#
# If the command exits but its output stays open with nothing new for STALL_DRAIN_S seconds
# (default 30), all the step's processes are listed and killed, also those that do not hold the
# output. If nothing holds the output open, what the command left running is left alone. Two kinds
# of process can go on running after a kill: one that this user may not end, which is named in a
# warning if it still runs 10 seconds later, and one that no poll saw while its parent still ran
# (one the command itself started is always found). What such a process starts is not seen either.
#
# Either way it reports how long the step took, how much CPU and I/O its processes used (at least:
# what a process does after the last poll that saw it is not counted) and what the runner received,
# as a notice. That last count is for the notice alone. It says "at least" when a reading failed, and
# "unknown" when there is nothing to compare. For this script's own tests, STALL_S overrides
# STALL_MIN in seconds and STALL_POLL_S, which must be above 0, sets the poll interval.
$ErrorActionPreference = 'Stop'

$Name = if ($args.Count -gt 0) { "$($args[0])" } else { 'step' }
$Command = @($args | Select-Object -Skip 1 | ForEach-Object { "$_" })
if ($Command.Count -gt 0 -and $Command[0] -eq '--') { $Command = @($Command | Select-Object -Skip 1) }
if ($Command.Count -eq 0) {
    [Console]::Error.WriteLine('stall-watch.ps1: no command given')
    exit 2
}

$stallS = if ($env:STALL_S) { [double]$env:STALL_S } else { 60 * [double]($env:STALL_MIN ?? 20) }
$pollS = [double]($env:STALL_POLL_S ?? 5)
$drainS = [double]($env:STALL_DRAIN_S ?? 30)
$ioMib = [double]($env:STALL_IO_MIB ?? 4)
$ioStep = [long][math]::Ceiling($ioMib * 1MB)
$cpuStep = [double]($env:STALL_CPU_S ?? 60)
if ($pollS -le 0) {
    [Console]::Error.WriteLine("stall-watch.ps1: STALL_POLL_S must be above 0: $pollS")
    exit 2
}

# What the runner received, for the notice only, so a count that cannot be read must never end this
# script and leave the step unwatched. Each adapter is compared with its own last reading: one that
# was unreadable or away for a while is then neither lost nor counted from zero. The first reading of
# an adapter is only the start of its count
$rxLast = @{}
$rxTotal = 0L
$rxKnown = $false
$rxMissed = $false
function Update-Rx {
    try {
        foreach ($nic in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
            if ($nic.NetworkInterfaceType -eq [System.Net.NetworkInformation.NetworkInterfaceType]::Loopback) { continue }
            try { $bytes = [long]$nic.GetIPStatistics().BytesReceived } catch { $script:rxMissed = $true; continue }
            $last = $script:rxLast[$nic.Id]
            if ($null -ne $last) {
                $script:rxKnown = $true
                # Only increases: an adapter that is reset starts again at 0
                if ($bytes -gt $last) { $script:rxTotal += $bytes - $last }
            }
            $script:rxLast[$nic.Id] = $bytes
        }
    } catch { $script:rxMissed = $true }
}
function Format-Span([double]$s) { '{0}m {1:00}s' -f [math]::Floor($s / 60), [math]::Floor($s % 60) }
function Format-Mib([long]$b) { '{0:0.0} MiB' -f ($b / 1MB) }
function Write-Line([string]$s) { [Console]::Out.WriteLine($s) }
# A start time as a number that two readings of it can be compared by; 0 when there is none
function Get-Ticks($time) { if ($time) { ([DateTime]$time).ToUniversalTime().Ticks } else { 0L } }
# The step's processes: the command, each one that a poll saw before and that is still the same
# (number and start time), and every process under these, by parent id. Windows keeps that id after
# the parent has exited, and may give the number to a new process. So a process that started before
# its parent did is the child of an earlier one with that number, and not part of the step. (If the
# clock is set back, a child started before it has caught up with its parent's start is missed too)
function Get-Tree([int]$root) {
    $all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, CommandLine,
        KernelModeTime, UserModeTime, ReadTransferCount, WriteTransferCount, OtherTransferCount, CreationDate)
    # When each process of the step started, by its id
    $born = @{ $root = $script:rootBorn }
    foreach ($p in $all) {
        $was = $script:seen[[int]$p.ProcessId]
        if ($was -and $was[2] -eq (Get-Ticks $p.CreationDate)) { $born[[int]$p.ProcessId] = $was[2] }
    }
    do {
        $grew = $false
        foreach ($p in $all) {
            $parentBorn = $born[[int]$p.ParentProcessId]
            if ($null -eq $parentBorn -or $born.ContainsKey([int]$p.ProcessId)) { continue }
            $ownBorn = Get-Ticks $p.CreationDate
            if ($ownBorn -ge $parentBorn) { $born[[int]$p.ProcessId] = $ownBorn; $grew = $true }
        }
    } while ($grew)
    $all | Where-Object { $born.ContainsKey([int]$_.ProcessId) -and $_.ProcessId -ne $PID }
}
# A failed process-list read must not end the script before the kill that follows: under
# $ErrorActionPreference = 'Stop' it would exit 1 and leave the step's processes running
function Show-Tree([int]$root) {
    try {
        foreach ($p in Get-Tree $root) {
            $cmd = "$($p.CommandLine)"
            if ($cmd.Length -gt 300) { $cmd = $cmd.Substring(0, 300) + '...' }
            Write-Line ('{0,7} ppid {1,7} {2}: {3}' -f $p.ProcessId, $p.ParentProcessId, $p.Name, $cmd)
        }
    } catch {
        Write-Line "(the process list could not be read: $($_.Exception.Message))"
    }
}

$exe = (Get-Command $Command[0] -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $exe) {
    [Console]::Error.WriteLine("stall-watch.ps1: $($Command[0]) is not a program on PATH")
    exit 127
}
$psi = [System.Diagnostics.ProcessStartInfo]::new($exe)
foreach ($a in @($Command | Select-Object -Skip 1)) { $psi.ArgumentList.Add($a) }
$psi.UseShellExecute = $false
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
$psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8

$tail = [System.Collections.Generic.Queue[string]]::new()
$script:lastLine = [DateTime]::UtcNow

$start = [DateTime]::UtcNow
Update-Rx
# The CPU seconds and I/O bytes of each process of the step, by its id, at the last poll that saw it,
# and when it started
$seen = @{}
# The step's processes at the last poll
$step = @()
$cpuSince = 0.0
$ioSince = 0L
$cpuTotal = 0.0
$ioTotal = 0L
$probeFailed = $false
$proc = [System.Diagnostics.Process]::Start($psi)
# Windows still tells the start time of a command that has already ended, and gives its number to no
# other process, while $proc is open. Elsewhere it can be $null; the time before the start will do.
# Rounded down to a whole microsecond, as in the process list, so that no child seems to be older
$rootBorn = Get-Ticks ($proc.StartTime ?? $start)
$rootBorn -= $rootBorn % 10
$readers = @(
    @{ Stream = $proc.StandardOutput; Task = $proc.StandardOutput.ReadLineAsync(); Done = $false },
    @{ Stream = $proc.StandardError; Task = $proc.StandardError.ReadLineAsync(); Done = $false }
)
# Copies every line that has arrived; says whether either stream had one
function Read-Lines {
    $got = $false
    foreach ($r in $readers) {
        while (-not $r.Done -and $r.Task.IsCompleted) {
            $line = $r.Task.Result
            if ($null -eq $line) { $r.Done = $true; break }
            Write-Line $line
            $tail.Enqueue($line)
            if ($tail.Count -gt 40) { [void]$tail.Dequeue() }
            $script:lastLine = [DateTime]::UtcNow
            $got = $true
            $r.Task = $r.Stream.ReadLineAsync()
        }
    }
    $got
}
# Adds what each process of the step did since the last poll (all of it, for a process seen for the
# first time). Says false when the process list could not be read: a probe that fails must never let
# a step be stopped, so the caller counts that poll as progress
function Update-Tree {
    try { $script:step = @(Get-Tree $proc.Id) } catch { $script:probeFailed = $true; return $false }
    foreach ($p in $script:step) {
        $id = [int]$p.ProcessId
        $born = Get-Ticks $p.CreationDate
        $cpu = ([double]$p.KernelModeTime + [double]$p.UserModeTime) / 1e7
        $io = [long]$p.ReadTransferCount + [long]$p.WriteTransferCount + [long]$p.OtherTransferCount
        $prev = $script:seen[$id]
        if ($prev -and $prev[2] -ne $born) { $prev = $null }
        $dc = if ($prev) { $cpu - $prev[0] } else { $cpu }
        $di = if ($prev) { $io - $prev[1] } else { $io }
        if ($dc -gt 0) { $script:cpuSince += $dc; $script:cpuTotal += $dc }
        if ($di -gt 0) { $script:ioSince += $di; $script:ioTotal += $di }
        $script:seen[$id] = @($cpu, $io, $born)
    }
    $true
}
# Kills process $id if it is the one that started at $born. While its handle is open, Windows gives
# its number to no other process, so what is killed is what was checked. The process list has whole
# microseconds and StartTime tenths of one, hence the margin: a millisecond (10000 ticks), in which
# no number is given out twice. One that has ended or may not be ended is no error here: the next
# look finds out
function Stop-Seen([int]$id, [long]$born) {
    $live = $null
    try {
        $live = [System.Diagnostics.Process]::GetProcessById($id)
        if ($live.SafeHandle -and [math]::Abs((Get-Ticks $live.StartTime) - $born) -lt 10000) {
            Stop-Process -InputObject $live -Force
        }
    } catch { } finally { if ($live) { $live.Dispose() } }
}
# Kills every process of the step. Looks ten times, a second apart, since a process can start another
# between the look and the kill. Then names what is left: the number and the program only, since
# arguments can hold secrets
function Stop-Step {
    foreach ($look in 1..10) {
        $read = Update-Tree
        if ($read) {
            if ($script:step.Count -eq 0) { return }
            foreach ($p in $script:step) { Stop-Seen $p.ProcessId (Get-Ticks $p.CreationDate) }
        }
        Start-Sleep -Seconds 1
    }
    if ($read) {
        Write-Line "::warning title=$Name still running::not stopped: $(@($script:step | ForEach-Object { "$($_.ProcessId) $($_.Name)" }) -join ', ')"
    } else {
        Write-Line '(the process list could not be read, so a process that still runs may be neither killed nor named)'
    }
}
function Format-Activity([double]$cpu, [long]$io) { 'at least {0:0.0} s of CPU and {1}' -f $cpu, (Format-Mib $io) }

# Setting the clock does not change a stopwatch, so the polls go on after that
$sincePoll = [System.Diagnostics.Stopwatch]::StartNew()
$newLine = $false
$quiet = 0.0
$stalled = $false
while (-not $proc.HasExited) {
    if (Read-Lines) { $newLine = $true }
    if ($sincePoll.Elapsed.TotalSeconds -ge $pollS) {
        $sincePoll.Restart()
        $now = [DateTime]::UtcNow
        Update-Rx
        $probed = Update-Tree
        if ($newLine -or -not $probed -or $cpuSince -ge $cpuStep -or $ioSince -ge $ioStep) {
            $newLine = $false
            $quiet = 0.0
            $cpuSince = 0.0
            $ioSince = 0L
        } else {
            $quiet += $pollS
        }
        if ($quiet -ge $stallS -and -not $proc.HasExited) {
            $stalled = $true
            $elapsed = ($now - $start).TotalSeconds
            Write-Line "::error title=$Name stalled::no output, and its processes used under $cpuStep s of CPU and $ioMib MiB of I/O, for $(Format-Span $quiet), after $(Format-Span $elapsed); stopping it. The hang record is in the step's log."
            Write-Line "===== HANG RECORD: $Name ====="
            Write-Line "running:     $($Command -join ' ')"
            Write-Line "elapsed:     $(Format-Span $elapsed)"
            Write-Line "last output: $(Format-Span ($now - $script:lastLine).TotalSeconds) ago, at $($script:lastLine.ToString('HH:mm:ss'))Z"
            Write-Line "activity:    $(Format-Activity $cpuSince $ioSince) since the last progress; $(Format-Activity $cpuTotal $ioTotal) in all"
            Write-Line '----- last 40 lines -----'
            foreach ($l in $tail) { Write-Line $l }
            Write-Line '----- process tree -----'
            Show-Tree $proc.Id
            Write-Line '===== END HANG RECORD ====='
            try { $proc.Kill($true) } catch { }
            Stop-Step
            break
        }
    }
    Start-Sleep -Milliseconds 100
}
$proc.WaitForExit(10000) | Out-Null

# A process the command left holding its output open keeps the step waiting. With nothing new for
# STALL_DRAIN_S seconds, all that is left of the step is listed and killed. The polls go on until
# then, to see what the processes that are left start. Quiet time is counted in looks here too, each
# one 0.1 seconds
$quiet = 0
while (($readers | Where-Object { -not $_.Done }).Count -gt 0) {
    if (Read-Lines) { $quiet = 0 }
    if ($sincePoll.Elapsed.TotalSeconds -ge $pollS) {
        $sincePoll.Restart()
        [void](Update-Tree)
    }
    if ($quiet / 10 -ge $drainS) {
        Write-Line "::notice title=$Name leftovers::the command ended, but its output stayed open for $($drainS)s with nothing new; stopping what it left running"
        Show-Tree $proc.Id
        Stop-Step
        break
    }
    Start-Sleep -Milliseconds 100
    $quiet++
}
Update-Rx

$took = Format-Span ([DateTime]::UtcNow - $start).TotalSeconds
$received = if (-not $rxKnown) { 'an unknown amount' } elseif ($rxMissed) { "at least $(Format-Mib $rxTotal)" } else { Format-Mib $rxTotal }
$used = "its processes used $(Format-Activity $cpuTotal $ioTotal); the runner received $received"
if ($probeFailed) { $used += '; the process list could not always be read, and those polls counted as progress' }
if ($stalled) {
    Write-Line "::notice title=$Name duration::$Name stalled and was stopped after $took; $used"
    exit 124
}
$code = $proc.ExitCode
Write-Line "::notice title=$Name duration::$Name took $took (exit $code); $used"
exit $code
