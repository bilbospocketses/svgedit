# The PowerShell counterpart of stall-watch.sh, for Windows and Linux: runs a CI step's command and stops it only when
# it stops making progress, never for taking long. See stall-watch.sh for why, and for the rule both share. Several
# repositories use the same two files: a change to one is copied to the others.
#
#   pwsh -NoProfile -File .github/scripts/stall-watch.ps1 --kind own|outside NAME COMMAND [ARGS...]
#
# It has no param() block on purpose: with one, PowerShell would bind the command's own switches (cmake's -B, -G, -D...)
# to this script's parameters. Every argument arrives untouched in $args, and --kind is read only as the first. COMMAND may
# be an absolute path to a program.
# Unlike stall-watch.sh it keeps no log file, and it keeps the command's two streams apart: stderr goes to this watcher's
# stderr and stdout to its stdout, so a caller can parse stdout alone, and a line on either counts as progress. Its own
# lines (notices, the hang record and process lists) go to stdout, or to its stderr when STALL_DIAGNOSTICS_TO_STDERR=1,
# so that its stdout is the command's stdout and nothing else. It never asks docker, and stops no container.
#
# --kind says whose program the step waits for, and has no default (exit 2 without it), since what counts as progress
# depends on it. It names whose code does the work: a run of our own tests is own, whoever starts it (pwsh, docker, npm).
# - own: our own code. Only a new line of output is progress. A loop that burns CPU in silence is a hang.
# - outside: somebody else's program. A new line is progress, and so is ANY gain in CPU, reading or writing of the step's
#   processes (see below), however small. When a step lives on that alone, without a line, for STALL_SUSPECT_MIN minutes
#   (default 60), a notice says so, and again after each such time. It is a notice only: the step is not stopped. An idle
#   pwsh or .NET program uses a little CPU all the time, so as an outside step it never stalls.
# The runner's received bytes do not count: a Windows runner receives about 40 KiB/s in the background (streamflex PR
# #64's Build step: 1.4 MiB in 35 s, downloading nothing), which would make a hang look like progress. A download still
# counts, as the bytes it writes. The one exception is a docker or podman client in an outside step, whose work is done by
# processes that are not under it. Of that client, output and any gain in CPU count, and so do STALL_RX_MIB MiB (default 4)
# received by the runner; its own reading and writing does not, since it keeps its connection alive with that also when
# nothing happens. So on a machine that receives that much for others, a client that hangs is not stopped, only noticed.
# A process that starts and ends between two polls is not seen; its parent's work still is.
#
# A reading that fails is unknown, never zero and never an end. A poll that cannot read the process list, or a process of the
# step, and sees no gain says nothing about an outside step: it is neither progress nor quiet time. A process whose entry is
# there and cannot be read still belongs to the step. Hidden reading and writing alone makes no poll unknown: a process
# whose CPU can be read is judged by its CPU, or no step with a sudo child could ever stall.
#
# With no progress for STALL_MIN minutes (default 20), the step has stalled: it takes a hang record (what was
# running, how long, when the last line came, the last lines and the step's processes, each cut to 500 characters), stops the
# step, and only then prints the record and exits 124: an output that nobody reads cannot hold up the stop. When the stop
# itself has to wait, the record comes after that wait.
# Otherwise it exits with the command's own exit code. Quiet time is counted in polls, as in stall-watch.sh: each poll
# without progress adds the poll interval, so a clock that is set, or a machine that sleeps, adds no quiet time.
#
# The step's processes are the command, each process that an earlier poll saw in the step, and all that these start. One
# whose parent has ended thus still belongs to the step: its work counts, and what it starts is found. Its start time
# tells it from a later process with its number, which is never counted or killed. Linux also tells them by their
# session and by this run's mark in their environment (the variable STALL_WATCH_<numbers>, which they inherit).
#
# If the command exits but its output stays open with nothing new for STALL_DRAIN_S seconds (default 30), all the step's
# processes are listed and stopped, also those that do not hold the output. If nothing holds the output open, what the
# command left running is left alone.
#
# The step is always stopped in the same way: look, kill what was found, and look again, until a look finds nobody and
# the command's own handle has shown its exit. None of its processes may act on the end of another: a shell whose child is
# killed first would go on with its next command. So on Linux all of them are frozen (SIGSTOP) before the first is killed,
# and on Windows, which has no such signal, parents are killed before their children. (stall-watch.sh sends TERM first. A
# script that catches TERM does go on after it, as TERM allows: the grace is there for one that cleans up.) Only the
# command has a handle here that proves its end; of the others the script says that none is seen any more.
#
# The end is NOT PROVEN when only processes are left that this user may not end: waiting for those proves nothing, so that
# is said at once. Nor is it when nothing changes for a whole stall window after a kill that was taken, or while the process
# list or a process of the step cannot be read, or when the output is still open STALL_DRAIN_S seconds after the stop, held
# by a process that no poll saw while its parent still ran; what that one prints does not prolong the wait. The script then
# says so, names who is left by number, program and start time, and exits 1 if the command itself ended with 0. The other
# exit codes stay as they are.
#
# A line that cannot be written, as on a terminal that is gone, is lost, and with it every later line of the same stream, also
# when that could be written again; the watching and the stop go on. A command that ended with 0 then exits 1, and the duration
# line says so, unless only this script's own last line was lost. What neither watcher promises is in the header of stall-watch.sh.
#
# On Linux a signal to this script is only noted, and the step then stopped as above. It goes to no process group, and to
# one kind of process only: once the whole step is frozen, each docker or podman client of it is let go on and gets the same
# signal, by its number AND start time, since it passes that on to its container, which runs outside the step and is not
# ended by the client's end. The rest stays frozen, so no next command runs. The clients are waited for until nothing has
# changed for 10 seconds, counted in looks, and then all are killed as above. After a stall no client gets a signal.
# Meanwhile only what a client prints into this watcher is read. One that prints into a pipe of the step, whose reader is
# frozen, can stand in its write until it is killed after the 10 seconds; by then it has passed the signal on, which it does
# apart from its output (measured with docker run on 2026-12-25: the container was gone within a second, the client after 13).
# Whether the container ends depends on its first process, and is not seen here: one without a handler for the signal
# ignores it, as every process 1 does, unless the container was started with --init.
#
# SIGTERM/SIGHUP exit 128+signal with a duration notice; SIGINT/SIGQUIT end through PowerShell's own stop after the same
# cleanup, without that notice, and exit 128+signal too (130, 131). A signal that comes after a stall does the same.
# On Windows it handles no signal: a Ctrl+C reaches the
# command from the console, and the watcher ends through PowerShell's own stop, with no notice and no cleanup of its own,
# and exits 130. PowerShell's stop alone would exit 0, and a step whose watcher was interrupted would read
# green. So the code never hangs on an exit statement: the outermost finally, at the end of this file, always sets one,
# and from its first statement on an interrupted watcher exits 0 only when its command had already ended with 0. So run
# it as a pwsh process of its own (-File): in a caller's process it sets that process's exit code too, unless the caller
# ends with an exit of its own.
#
# Normal and stalled ends report how long the step took, its longest silence, how much CPU and I/O its processes used (at
# least: what a process does after the last poll that saw it is not counted) and what the runner received, as a notice.
# That last count is for the notice alone. It says "at least" when a reading failed, and "unknown" when there is nothing to compare.
# Processes are named without their arguments, which can hold secrets. For this script's own tests, STALL_S overrides
# STALL_MIN in seconds, STALL_SUSPECT_S does the same for STALL_SUSPECT_MIN, and STALL_POLL_S sets the poll interval. These
# five must be above 0. And on Linux the Windows rules apply when the caller has a function Get-CimInstance that gives the
# process list.
# $own is this script's own exit code, unset until it has one. Each exit sets it, gives it to the host, and only then exits.
# An interrupt can replace the exit itself, but not the code: before the host has it, the stop runs the outermost finally,
# which sets it and which a later interrupt cannot end; after that, the host keeps it. (An error's own exit 1 wins over both.)
# The outermost try is not indented.
$own = $null
try {
$ErrorActionPreference = 'Stop'

$rest = @($args)
$kind = ''
if ($rest.Count -gt 0 -and "$($rest[0])" -ceq '--kind') {
    $kind = "$($rest[1])"
    $rest = @($rest | Select-Object -Skip 2)
}
$Name = if ($rest.Count -gt 0) { "$($rest[0])" } else { 'step' }
$Command = @($rest | Select-Object -Skip 1 | ForEach-Object { "$_" })
if ($Command.Count -gt 0 -and $Command[0] -eq '--') { $Command = @($Command | Select-Object -Skip 1) }
if ($Command.Count -eq 0) {
    try { [Console]::Error.WriteLine('stall-watch.ps1: no command given') } catch { $null = $_ }
    $own = 2
    $Host.SetShouldExit($own)
    exit $own
}

# The kind and every number are checked before the command starts
$refused = ''
function Read-Setting([string]$setting, [double]$default) {
    $text = [Environment]::GetEnvironmentVariable($setting)
    if (-not $text) { return $default }
    $number = 0.0
    $style = [Globalization.NumberStyles]'AllowDecimalPoint, AllowExponent'
    if ([double]::TryParse($text, $style, [Globalization.CultureInfo]::InvariantCulture, [ref]$number)) { return $number }
    $script:refused = "$setting is not a number: $text"
    $default
}
$stallS = if ($env:STALL_S) { Read-Setting STALL_S 0 } else { 60 * (Read-Setting STALL_MIN 20) }
$pollS = Read-Setting STALL_POLL_S 5
$drainS = Read-Setting STALL_DRAIN_S 30
$rxStep = 1MB * (Read-Setting STALL_RX_MIB 4)
$suspectS = if ($env:STALL_SUSPECT_S) { Read-Setting STALL_SUSPECT_S 0 } else { 60 * (Read-Setting STALL_SUSPECT_MIN 60) }
if (-not $refused -and $pollS -le 0) { $refused = "STALL_POLL_S must be above 0: $pollS" }
if (-not $refused -and $stallS -le 0) { $refused = 'STALL_MIN and STALL_S must be above 0: every step would be stopped at its first poll' }
if (-not $refused -and $suspectS -le 0) { $refused = 'STALL_SUSPECT_MIN and STALL_SUSPECT_S must be above 0: a notice at every poll says nothing' }
# There was a floor under what counts as progress. Nobody may rely on one that is not there
if ($env:STALL_CPU_S -or $env:STALL_IO_MIB) { $refused = 'STALL_CPU_S and STALL_IO_MIB are gone: any gain is progress for --kind outside, and none is for --kind own' }
if ($kind -cnotin 'own', 'outside') { $refused = "whose program is it? --kind own or --kind outside is needed first, not '$kind'" }
if ($refused) {
    try { [Console]::Error.WriteLine("stall-watch.ps1: $refused") } catch { $null = $_ }
    $own = 2
    $Host.SetShouldExit($own)
    exit $own
}
$diagnosticsToStderr = $env:STALL_DIAGNOSTICS_TO_STDERR -eq '1'
# The Windows rules, which read the process list with Get-CimInstance; the Linux ones read /proc
$cimRules = $IsWindows -or [bool](Get-Command Get-CimInstance -CommandType Function -ErrorAction SilentlyContinue)

# What the runner received, for the notice and for a docker or podman client (rxSince: since the last progress). A count
# that cannot be read must never end this script and leave the step unwatched. Each adapter is compared with its own last
# reading: one that was unreadable or away for a while is then neither lost nor counted from zero. The first reading of an
# adapter is only the start of its count
$rxLast = @{}
$rxTotal = 0L
$rxSince = 0L
$rxKnown = $false
$rxMissed = $false
function Measure-Rx {
    try {
        foreach ($nic in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
            if ($nic.NetworkInterfaceType -eq [System.Net.NetworkInformation.NetworkInterfaceType]::Loopback) { continue }
            try { $bytes = [long]$nic.GetIPStatistics().BytesReceived } catch { $script:rxMissed = $true; continue }
            $last = $script:rxLast[$nic.Id]
            if ($null -ne $last) {
                $script:rxKnown = $true
                # Only increases: an adapter that is reset starts again at 0
                if ($bytes -gt $last) { $script:rxTotal += $bytes - $last; $script:rxSince += $bytes - $last }
            }
            $script:rxLast[$nic.Id] = $bytes
        }
    } catch { $script:rxMissed = $true }
}
function Format-Span([double]$s) { '{0}m {1:00}s' -f [math]::Floor($s / 60), [math]::Floor($s % 60) }
function Format-Mib([long]$b) { '{0:0.0} MiB' -f ($b / 1MB) }
# Received bytes in words: a reading that failed, or that has nothing to be compared with, is no 0
function Format-Received([long]$b) { if (-not $script:rxKnown) { 'an unknown amount' } elseif ($script:rxMissed) { "at least $(Format-Mib $b)" } else { Format-Mib $b } }
function Format-Activity([double]$cpu, [long]$io) { 'at least {0:0.0} s of CPU and {1}' -f $cpu, (Format-Mib $io) }
# Whether a line could not be written. That never ends the watching or the stop, and a step whose output is lost never reads green
$lost = $false
# This watcher's own lines; the command's own stdout lines are copied by Read-Lines, below
function Write-Line([string]$s) {
    try { if ($script:diagnosticsToStderr) { [Console]::Error.WriteLine($s) } else { [Console]::Out.WriteLine($s) } } catch { $script:lost = $true }
}
# A start time as a number that two readings of it can be compared by; 0 when there is none
function Get-Ticks($time) { if ($time) { ([DateTime]$time).ToUniversalTime().Ticks } else { 0L } }

# Linux: reads the start time of the command, while it is not known: -1, which fits no process. A read that fails leaves it
# so, and the next look asks again. That the command has not ended AFTER the read shows that the number was still its own
function Find-RootBorn {
    try {
        $stat = [IO.File]::ReadAllText("/proc/$($proc.Id)/stat")
        $found = [long]$stat.Substring($stat.LastIndexOf(') ') + 2).Split(' ')[19]
    } catch { return }
    if ($found -le 0 -or $proc.HasExited) { return }
    $script:rootBorn = $found
    if ($script:seen[$proc.Id]) { $script:seen[$proc.Id][2] = $found }
}
# The step's processes that run: $root, which is the command, and all that belongs to it, by the rules in the header. Each
# has its number, its start time (Born: clock ticks since the machine started on Linux, .NET ticks on Windows), its program
# and its counters, which are $null when they cannot be read. An entry that is there and cannot be read is listed with Unread
# when the last complete list, which is $step, had its number, or when it is the command's and that has not ended. The number
# of one that has ended says nothing: it can be somebody else's by now. What earlier polls found is in $seen, by number: CPU,
# I/O, Born, the program, and the CPU at the last line of output
function Get-Tree([int]$root) {
    if (-not $IsWindows -and -not $script:cimRules) {
        if (-not $script:clockTicks) {
            $getconf = (Get-Command getconf -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
            $script:clockTicks = [double](& $getconf CLK_TCK)
            if ($LASTEXITCODE -ne 0 -or $script:clockTicks -le 0) { throw 'cannot read CLK_TCK for /proc CPU counters' }
        }
        if ($script:rootBorn -lt 0) { Find-RootBorn }
        # Every process that runs: parent, session, start time, program, user and kernel ticks
        $all = @{}
        $blind = @{}
        foreach ($dir in [IO.Directory]::EnumerateDirectories('/proc')) {
            $id = 0
            if (-not [int]::TryParse([IO.Path]::GetFileName($dir), [ref]$id) -or $id -eq $PID) { continue }
            $stat = ''
            $failure = $null
            try { $stat = [IO.File]::ReadAllText("$dir/stat") } catch { $failure = $_ }
            # The program can contain spaces and parentheses; the fields start after its LAST closing parenthesis.
            $close = $stat.LastIndexOf(') ')
            $f = @()
            if ($close -ge 0) { $f = $stat.Substring($close + 2).Trim().Split(' ') }
            if ($f.Count -lt 20) {
                # One that ends during the look is normal, and another user's may be hidden. Any other failure, but for a process
                # of the step, means that the list cannot be read
                if (-not [IO.File]::Exists("$dir/stat")) { continue }
                $was = if ($script:seen) { $script:seen[$id] }
                if ($was -and $(if ($id -eq $root) { -not $proc.HasExited } else { $id -in @($script:step | ForEach-Object { [int]$_.ProcessId }) })) { $blind[$id] = $was }
                elseif ($failure -and $failure.Exception.GetBaseException() -isnot [UnauthorizedAccessException]) { throw $failure }
                continue
            }
            if ($f[0] -in 'Z', 'X') { continue }
            $open = $stat.IndexOf('(')
            $all[$id] = @([int]$f[1], [int]$f[3], [long]$f[19], $stat.Substring($open + 1, $close - $open - 1), [double]$f[11], [double]$f[12])
        }
        if (-not $all.Count) { throw '/proc lists no process' }
        $keep = [Collections.Generic.HashSet[int]]::new()
        foreach ($id in $all.Keys) {
            $born = $all[$id][2]
            $was = if ($script:seen) { $script:seen[$id] }
            if (($id -eq $root -and (-not $script:rootBorn -or $born -eq $script:rootBorn)) -or ($was -and $was[2] -eq $born)) { [void]$keep.Add($id); continue }
            # A process keeps the mark it was started with, or never gets one except from its parent, so it is read once
            if (-not $script:stepMark -or $script:examined.Contains("${id}:$born")) { continue }
            [void]$script:examined.Add("${id}:$born")
            try {
                $environ = [IO.File]::ReadAllText("/proc/$id/environ")
                if ($environ.Contains("$($script:stepMark)=")) { [void]$keep.Add($id) }
                # Cleared, or the process is just being replaced by a new program: asked again at the next look
                elseif (-not $environ) { [void]$script:examined.Remove("${id}:$born") }
            } catch {
                # Another user's stays closed. Any other failure says nothing, so it is asked again too
                if ($_.Exception.GetBaseException() -isnot [UnauthorizedAccessException]) { [void]$script:examined.Remove("${id}:$born") }
            }
        }
        # A session whose leader has ended: its number goes to no other process until it is empty
        $orphaned = @($(if ($script:stepSessions) { $script:stepSessions }) | Where-Object { -not $all.ContainsKey($_) })
        do {
            $grew = $false
            foreach ($id in $all.Keys) {
                if ($keep.Contains($id)) { continue }
                if ($keep.Contains($all[$id][0]) -or $blind.ContainsKey($all[$id][0]) -or $keep.Contains($all[$id][1]) -or $all[$id][1] -in $orphaned) { [void]$keep.Add($id); $grew = $true }
            }
        } while ($grew)
        $script:stepSessions = @($keep | ForEach-Object { $all[$_][1] } | Where-Object { $keep.Contains($_) -or $_ -in $orphaned } | Select-Object -Unique)
        foreach ($id in $keep) {
            # A setuid or non-dumpable process hides its I/O, and one that has just ended has none left: unknown, not zero
            $io = @{}
            try {
                foreach ($line in [IO.File]::ReadAllLines("/proc/$id/io")) {
                    if ($line -match '^(rchar|wchar):\s+(\d+)$') { $io[$Matches[1]] = [long]$Matches[2] }
                }
            } catch { $null = $_ }
            [pscustomobject]@{
                ProcessId = $id; ParentProcessId = $all[$id][0]; Name = $all[$id][3]; Born = $all[$id][2]
                KernelModeTime = $all[$id][5] * 1e7 / $script:clockTicks
                UserModeTime = $all[$id][4] * 1e7 / $script:clockTicks
                ReadTransferCount = $io['rchar']; WriteTransferCount = $io['wchar']; OtherTransferCount = 0L; Unread = $false
            }
        }
        foreach ($id in $blind.Keys) {
            [pscustomobject]@{
                ProcessId = $id; ParentProcessId = 0; Name = $blind[$id][3]; Born = $blind[$id][2]; KernelModeTime = $null; UserModeTime = $null
                ReadTransferCount = $null; WriteTransferCount = $null; OtherTransferCount = $null; Unread = $true
            }
        }
        return
    }
    # By parent id, which Windows keeps after the parent has exited, and may give to a new process. So a process that started
    # before its parent did is the child of an earlier one with that number, and not part of the step. (If the clock is set
    # back, a child started before it has caught up with its parent's start is missed too)
    $all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, CommandLine,
        KernelModeTime, UserModeTime, ReadTransferCount, WriteTransferCount, OtherTransferCount, CreationDate)
    if (-not $all.Count) { throw 'Win32_Process lists no process' }
    # When each process of the step started, by its id
    $born = @{ $root = [long]$script:rootBorn }
    foreach ($p in $all) {
        $was = if ($script:seen) { $script:seen[[int]$p.ProcessId] }
        # Two start times that are not known (0) are not the same one
        if ($was -and $was[2] -gt 0 -and $was[2] -eq (Get-Ticks $p.CreationDate)) { $born[[int]$p.ProcessId] = $was[2] }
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
    $all | Where-Object { $born.ContainsKey([int]$_.ProcessId) -and $_.ProcessId -ne $PID } |
        Select-Object ProcessId, ParentProcessId, Name, KernelModeTime, UserModeTime, ReadTransferCount, WriteTransferCount, OtherTransferCount, @{ Name = 'Born'; Expression = { Get-Ticks $_.CreationDate } }
}
# A line for each process. The program only: arguments can hold secrets
function Format-Tree([object[]]$Tree) {
    foreach ($p in $Tree) { '{0,7} ppid {1,7} {2}' -f $p.ProcessId, $p.ParentProcessId, $p.Name }
}
# The first 500 characters of a line, without half of a pair of surrogates at the end
function Get-Short([string]$s) {
    if ($s.Length -le 500) { return $s }
    $s.Substring(0, $(if ([char]::IsHighSurrogate($s[499])) { 499 } else { 500 }))
}
# The hang record of a stall, from before the stop, until it has been printed
$record = @()
function Show-Record {
    foreach ($l in $script:record) { Write-Line $l }
    $script:record = @()
}

$exe = (Get-Command $Command[0] -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $exe) {
    try { [Console]::Error.WriteLine("stall-watch.ps1: $($Command[0]) is not a program on PATH") } catch { $null = $_ }
    $own = 127
    $Host.SetShouldExit($own)
    exit $own
}
$psi = [System.Diagnostics.ProcessStartInfo]::new($exe)
if (-not $cimRules) {
    # Signal callbacks run without a PowerShell runspace, so compiled code notes the signal. The polling/finally path then
    # stops the step's processes, each by its number AND its start time. The callback itself signals nobody
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
public sealed class QaWatchSignals : IDisposable {
    [DllImport("libc", SetLastError = true)] private static extern int kill(int pid, int signal);
    public static bool Send(int pid, int signal) { return pid > 0 && kill(pid, signal) == 0; }
    private readonly PosixSignalRegistration[] registrations = new PosixSignalRegistration[4];
    private int requestedSignal;
    public int RequestedSignal { get { return Volatile.Read(ref requestedSignal); } }
    public QaWatchSignals() {
        var signals = new[] { PosixSignal.SIGINT, PosixSignal.SIGTERM, PosixSignal.SIGHUP, PosixSignal.SIGQUIT };
        var nativeSignals = new[] { 2, 15, 1, 3 };
        try {
            for (int i = 0; i < signals.Length; i++) {
                int nativeSignal = nativeSignals[i];
                registrations[i] = PosixSignalRegistration.Create(signals[i], context => {
                    // Suppress the runtime's immediate exit so PowerShell can finish owned-tree cleanup.
                    context.Cancel = true;
                    Interlocked.CompareExchange(ref requestedSignal, nativeSignal, 0);
                });
            }
        } catch { Dispose(); throw; }
    }
    public void Dispose() {
        foreach (var registration in registrations) { if (registration != null) registration.Dispose(); }
    }
}
'@
    # Read before the start: Get-Tree needs it, and PowerShell can start no program once its terminal is gone
    try { $clockTicks = [double](& getconf CLK_TCK) } catch { $null = $_ }
    $setsid = (Get-Command setsid -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $psi = [System.Diagnostics.ProcessStartInfo]::new($setsid)
    $psi.ArgumentList.Add($exe)
}
foreach ($a in @($Command | Select-Object -Skip 1)) { $psi.ArgumentList.Add($a) }
$psi.UseShellExecute = $false
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
$psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
# This run's mark, and the processes that were already looked at for it
$stepMark = "STALL_WATCH_${PID}_$([Random]::Shared.Next())"
$examined = [Collections.Generic.HashSet[string]]::new()
$psi.Environment[$stepMark] = '1'

$tail = [System.Collections.Generic.Queue[string]]::new()
$script:lastLine = [DateTime]::UtcNow

$start = [DateTime]::UtcNow
# Durations are taken from stopwatches: setting the clock does not change those
$running = [System.Diagnostics.Stopwatch]::StartNew()
$sinceLine = [System.Diagnostics.Stopwatch]::StartNew()
Measure-Rx
# What the last poll that saw it read of each process of the step, by its id: CPU seconds, I/O bytes, start time and program;
# and its CPU seconds at the last line of output
$seen = @{}
# The step's processes at the last poll, and why the last list could not be read
$step = @()
$treeError = ''
# CPU and I/O since the last line of output, and in all
$cpuSince = 0.0
$ioSince = 0L
$cpuTotal = 0.0
$ioTotal = 0L
$probeFailed = $false
# Whether the last poll saw any of them do anything, whether it could not read one of them, and whether one of them is a
# docker or podman client
$moved = $false
$unread = $false
$client = $false
# The longest time without a line, in seconds: counted in polls like quiet time, so it says how close the step came to being
# stopped
$longest = 0.0
# Adds what each process of the step did since the last poll (all of it, for a process seen for the first time). What one did
# while that could not be read is unknown, and no gain of the poll that reads it again. Says false when the process list
# could not be read
function Measure-Tree {
    $script:moved = $false
    $script:unread = $false
    $script:client = $false
    try { $script:step = @(Get-Tree $proc.Id) }
    catch { $script:probeFailed = $true; $script:treeError = $_.Exception.Message; return $false }
    $listed = $false
    foreach ($p in $script:step) {
        $id = [int]$p.ProcessId
        if ($id -eq $proc.Id) { $listed = $true }
        $remote = $p.Name -match '^(docker|podman)'
        if ($remote) { $script:client = $true }
        $prev = $script:seen[$id]
        if ($prev -and $prev[2] -ne $p.Born) { $prev = $null }
        if ($null -eq $p.KernelModeTime -or $null -eq $p.UserModeTime) {
            $script:unread = $true
            $cpu = if ($prev) { $prev[0] }
        } else {
            $cpu = ([double]$p.KernelModeTime + [double]$p.UserModeTime) / 1e7
            $dc = if (-not $prev) { $cpu } elseif ($null -ne $prev[0]) { $cpu - $prev[0] } else { 0.0 }
            if ($dc -gt 0) { $script:moved = $true; $script:cpuSince += $dc; $script:cpuTotal += $dc }
        }
        if ($null -eq $p.ReadTransferCount -or $null -eq $p.WriteTransferCount -or $null -eq $p.OtherTransferCount) { $io = if ($prev) { $prev[1] } }
        else {
            $io = [long]$p.ReadTransferCount + [long]$p.WriteTransferCount + [long]$p.OtherTransferCount
            $di = if (-not $prev) { $io } elseif ($null -ne $prev[1]) { $io - $prev[1] } else { 0L }
            if ($di -gt 0) {
                # Of a docker or podman client this is no progress; what the runner receives is, in the main loop
                if (-not $remote) { $script:moved = $true }
                $script:ioSince += $di
                $script:ioTotal += $di
            }
        }
        # The CPU at the last line of output is not known either for one whose CPU could not be read then
        $script:seen[$id] = @($cpu, $io, $p.Born, $p.Name, $(if ($prev) { $prev[4] } elseif ($null -ne $cpu) { 0.0 }))
    }
    # The command runs and is not in the list: what it did is unknown
    if (-not $listed -and -not $proc.HasExited) { $script:unread = $true }
    $true
}
# Kills process $id if it is the one that started at $born. While its handle is open, Windows gives its number to no other
# process, so what is killed is what was checked. The process list has whole microseconds and StartTime tenths of one,
# hence the margin: a millisecond (10000 ticks), in which no number is given out twice. Says 'taken' when the kill was
# taken, 'refused' when it was not and the process still runs, 'unread' for one that is there and cannot be read (it may be
# another by now, so it gets no kill), and nothing for one that has ended or is not the same
function Stop-Seen {
    [Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseShouldProcessForStateChangingFunctions', '', Justification = 'Private to a script that is started to stop these processes.')]
    param([int]$id, [long]$born)
    $live = $null
    try {
        $live = [System.Diagnostics.Process]::GetProcessById($id)
        if ($IsWindows -or $script:cimRules) { $same = $live.SafeHandle -and [math]::Abs((Get-Ticks $live.StartTime) - $born) -lt 10000 }
        else {
            $stat = ''
            try { $stat = [IO.File]::ReadAllText("/proc/$id/stat") } catch { $null = $_ }
            if ($stat.LastIndexOf(') ') -lt 0) {
                if ([IO.Directory]::Exists("/proc/$id")) { 'unread' }
                return
            }
            $same = [long]$stat.Substring($stat.LastIndexOf(') ') + 2).Split(' ')[19] -eq $born
        }
        if ($same) { Stop-Process -InputObject $live -Force; 'taken' }
    } catch {
        # Whether it still runs can be hidden too, for another user's process
        $runs = [bool]$live
        try { if ($live -and $live.HasExited) { $runs = $false } } catch { $null = $_ }
        if ($runs) { 'refused' }
    } finally { if ($live) { $live.Dispose() } }
}
# Linux: freezes (19, SIGSTOP) or lets go on (18, SIGCONT) process $id if it is the one that started at $born. Says whether
# the signal was taken
function Send-Seen([int]$id, [long]$born, [int]$signal) {
    try { $stat = [IO.File]::ReadAllText("/proc/$id/stat") } catch { return $false }
    if ($stat.LastIndexOf(') ') -lt 0) { return $false }
    [long]$stat.Substring($stat.LastIndexOf(') ') + 2).Split(' ')[19] -eq $born -and [QaWatchSignals]::Send($id, $signal)
}
# The same processes, each after its parent
function Get-ParentsFirst([object[]]$Tree) {
    $rest = @($Tree)
    while ($rest.Count) {
        $ids = @($rest | ForEach-Object { [int]$_.ProcessId })
        $next = @($rest | Where-Object { [int]$_.ParentProcessId -notin $ids -or $_.ParentProcessId -eq $_.ProcessId })
        # Numbers that were used again can make a ring
        if (-not $next.Count) { return $rest }
        $next
        $rest = @($rest | Where-Object { [int]$_.ParentProcessId -in $ids -and $_.ParentProcessId -ne $_.ProcessId })
    }
}
# Linux, with the step frozen: lets each docker or podman client of it go on with signal $signal, as the header says, and
# waits for them. The signal is sent first, so that it is the first thing a client sees. What a client starts is frozen, and
# a client that is left when this returns is taken out of $frozen, so that the caller freezes it again before the kill. While
# the list cannot be read, or a client's entry, nothing changes, and the wait ends too
function Invoke-ClientEnd([int]$signal, [System.Collections.Generic.HashSet[string]]$frozen) {
    $told = [System.Collections.Generic.HashSet[string]]::new()
    $last = ''
    $same = 0
    while ($true) {
        # The same names as in Measure-Tree
        $clients = @($script:step | Where-Object { $_.Name -match '^(docker|podman)' })
        if (-not $clients.Count) { return }
        foreach ($p in $clients) {
            $key = "$($p.ProcessId):$($p.Born)"
            if ($told.Contains($key) -or -not (Send-Seen $p.ProcessId $p.Born $signal)) { continue }
            [void]$told.Add($key)
            [void]$frozen.Remove($key)
            $null = Send-Seen $p.ProcessId $p.Born 18
        }
        $now = @($clients | ForEach-Object { "$($_.ProcessId):$($_.Born)" } | Sort-Object) -join ' '
        if ($now -eq $last) { $same++ } else { $last = $now; $same = 0 }
        if ($same -ge 100) { return }
        Start-Sleep -Milliseconds 100
        # One whose output comes into this watcher could not end if nobody read it. Behind a pipe to a frozen program it can
        # stand in its write until the kill; its container has the signal by then (see the header)
        if (Test-Path Function:Read-Lines) { [void](Read-Lines) }
        if (Measure-Tree) {
            foreach ($p in $script:step) {
                $key = "$($p.ProcessId):$($p.Born)"
                if ($p.Name -notmatch '^(docker|podman)' -and -not $frozen.Contains($key) -and (Send-Seen $p.ProcessId $p.Born 19)) { [void]$frozen.Add($key) }
            }
        }
    }
}
# Stops every process of the step, once, as the header says. A process list that cannot be read is UNKNOWN, never an empty
# step: every process an earlier poll saw is then killed, and the list is read again. The time without a change is counted
# in looks. After 10 s of it (or half the stall window, if that is less) it says who is still there, since the wait can last
# a whole window. A process that refuses five kills in a row, and never took one, is given up: Windows also refuses one that
# is ending just then. A stop that a signal cut short is not done, so the finally does it again
$stopUnproven = $false
$stepStopped = $false
function Stop-Step {
    [Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseShouldProcessForStateChangingFunctions', '', Justification = 'Private to a script that is started to stop these processes.')]
    param()
    if ($script:stepStopped) { return }
    $states = [System.Collections.Generic.HashSet[string]]::new()
    $held = 0.0
    $told = $false
    $misread = $false
    # Refusals in a row, by number and start time; -1 for one that took a kill
    $refusals = @{}
    $frozen = [System.Collections.Generic.HashSet[string]]::new()
    # The signal that this stop is for; 0 for a stall and for leftovers
    $asked = if ($script:signals) { $script:signals.RequestedSignal } else { 0 }
    while ($true) {
        $read = Measure-Tree
        $waiting = $false
        if ($read) {
            if ($script:cimRules -or $IsWindows) { $script:step = @(Get-ParentsFirst $script:step) }
            else {
                # Until a look finds nobody new: a process can start another between the look and its signal, a frozen one cannot
                $new = $false
                foreach ($p in $script:step) {
                    $key = "$($p.ProcessId):$($p.Born)"
                    if (-not $frozen.Contains($key) -and (Send-Seen $p.ProcessId $p.Born 19)) { $new = $frozen.Add($key) }
                }
                if ($new) { continue }
                if ($asked) {
                    Invoke-ClientEnd $asked $frozen
                    $asked = 0
                    continue
                }
            }
            foreach ($p in $script:step) {
                $key = "$($p.ProcessId):$($p.Born)"
                $answer = Stop-Seen $p.ProcessId $p.Born
                if ($answer -eq 'taken') { $refusals[$key] = -1 }
                elseif ($answer -eq 'refused' -and $refusals[$key] -ne -1) { $refusals[$key] = 1 + $refusals[$key] }
                if ($refusals[$key] -lt 5) { $waiting = $true }
            }
        }
        else {
            if (-not $misread) { $misread = $true; Write-Line "(the exit cleanup could not read the process list: $($script:treeError))" }
            if (-not $IsWindows -and -not $script:cimRules) { foreach ($id in @($script:seen.Keys)) { $null = Send-Seen $id $script:seen[$id][2] 19 } }
            foreach ($id in @($script:seen.Keys)) { $null = Stop-Seen $id $script:seen[$id][2] }
        }
        $ended = $proc.HasExited
        if ($ended -and $read -and -not $script:step.Count) { $script:stepStopped = $true; return }
        $pause = if ($held -ge 10) { 1.0 } else { 0.1 }
        $those = @($script:step | ForEach-Object { "$($_.ProcessId) $($_.Name) (start $(if ($_.Born -lt 0) { 'unknown' } else { $_.Born })$(if ($_.Unread) { ', cannot be read' }))" }) -join ', '
        $who = if (-not $read) { "an unknown number of processes, since the process list cannot be read ($($script:treeError))$(if ($those) { "; last seen: $those" })" }
        elseif ($those) { "$($script:step.Count) process(es): $those" }
        else { "$($proc.Id), the command itself (start $(if ($script:rootBorn -lt 0) { 'unknown' } else { $script:rootBorn })), whose exit is not seen" }
        $given = if ($read -and $script:step.Count -and -not $waiting) { 'this user may not kill it' }
        if ($states.Add("$ended $who")) { $held = 0.0 } else { $held += $pause }
        if (-not $given -and -not $told -and $held -ge [Math]::Min(10, $stallS / 2)) {
            $told = $true
            Write-Line "::notice title=$Name stop::still there after the kill: $who; waiting until nothing has changed for $(Format-Span $stallS), then giving up"
        }
        if (-not $given -and $held -ge $stallS) {
            $given = if (-not $ended -or ($read -and @($script:step | Where-Object { -not $_.Unread }).Count)) { 'still running after the kill' } else { 'not seen to end after the kill' }
        }
        if ($given) {
            $script:stopUnproven = $true
            $script:stepStopped = $true
            # No process that is left alone may stay frozen
            if (-not $IsWindows -and -not $script:cimRules) { foreach ($id in @($script:seen.Keys)) { $null = Send-Seen $id $script:seen[$id][2] 18 } }
            Write-Line "::error title=$Name stop::$given, end not proven: $who"
            return
        }
        Start-Sleep -Milliseconds ($pause * 1000)
    }
}

$signals = $null
$proc = $null
# Not read yet. A stop right after the start of the command finds this, and asks
$rootBorn = -1L
try {
    if (-not $cimRules) { $signals = [QaWatchSignals]::new() }
    $proc = [System.Diagnostics.Process]::Start($psi)
    # When the command started. Windows still tells it for one that has already ended, and gives its number to no other
    # process, while $proc is open; elsewhere it can be $null, and the time before the start will do. Rounded down to a whole
    # microsecond, as in the process list, so that no child seems to be older. On Linux one that is gone already has no
    # start time left, and one that cannot be read now is asked for it again at each look
    if ($cimRules) {
        $rootBorn = Get-Ticks ($proc.StartTime ?? $start)
        $rootBorn -= $rootBorn % 10
    } else { Find-RootBorn }
    # So that the command itself is stopped even when no process list can ever be read
    $seen[$proc.Id] = @(0.0, 0L, $rootBorn, [IO.Path]::GetFileName($exe), 0.0)
    $stepSessions = @($proc.Id)
    $readers = @(
        @{ Stream = $proc.StandardOutput; Task = $proc.StandardOutput.ReadLineAsync(); Done = $false; IsError = $false },
        @{ Stream = $proc.StandardError; Task = $proc.StandardError.ReadLineAsync(); Done = $false; IsError = $true }
    )
    # Copies the lines that have arrived; says whether either stream had one. At most 10000 of each at a time, or a
    # command that prints without a pause would hold it for ever, and a signal would not be seen. $more says that there can be
    # more; the loops then go on without their pause, so that what a stopped step had still written is read in time
    $more = $false
    function Read-Lines {
        $got = $false
        $script:more = $false
        foreach ($r in $readers) {
            for ($n = 1; -not $r.Done -and $r.Task.IsCompleted; $n++) {
                if ($n -gt 10000) { $script:more = $true; break }
                $line = $r.Task.Result
                if ($null -eq $line) { $r.Done = $true; break }
                # A stream that refused one line gets no other: each try costs time, and a signal would wait for all of them
                if (-not $r.Lost) { try { if ($r.IsError) { [Console]::Error.WriteLine($line) } else { [Console]::Out.WriteLine($line) } } catch { $r.Lost = $script:lost = $true } }
                $tail.Enqueue($line)
                if ($tail.Count -gt 40) { [void]$tail.Dequeue() }
                $script:lastLine = [DateTime]::UtcNow
                $sinceLine.Restart()
                $got = $true
                $r.Task = $r.Stream.ReadLineAsync()
            }
        }
        $got
    }

    # Setting the clock does not change a stopwatch, so the polls go on after that
    $sincePoll = [System.Diagnostics.Stopwatch]::StartNew()
    $newLine = $false
    # In seconds: quiet, without progress; silent, without output; and blank, the part of silent in which what the processes
    # did could not be read
    $quiet = 0.0
    $silent = 0.0
    $blank = 0.0
    $suspectAt = $suspectS
    # What the runner had received at the last output, and whether a docker or podman client was seen since
    $rxSpoke = $rxTotal
    $clientRan = $false
    $stalled = $false
    while (-not $proc.HasExited) {
        if ($signals -and $signals.RequestedSignal) { break }
        if (Read-Lines) { $newLine = $true }
        if ($sincePoll.Elapsed.TotalSeconds -ge $pollS) {
            $sincePoll.Restart()
            Measure-Rx
            $probed = (Measure-Tree) -and -not $unread
            if ($client) { $clientRan = $true }
            if ($newLine) {
                $newLine = $false
                $quiet = $silent = $blank = 0.0
                $suspectAt = $suspectS
                $cpuSince = 0.0
                $ioSince = 0L
                $rxSince = 0L
                $rxSpoke = $rxTotal
                $clientRan = $false
                foreach ($one in $seen.Values) { $one[4] = $one[0] }
            } else {
                $silent += $pollS
                if ($silent -gt $longest) { $longest = $silent }
                if ($kind -ceq 'own') { $quiet += $pollS }
                elseif ($moved) { $quiet = 0.0; $rxSince = 0L }
                elseif (-not $probed) { $blank += $pollS }
                elseif ($client -and $rxSince -ge $rxStep) { $quiet = 0.0; $rxSince = 0L }
                else { $quiet += $pollS }
            }
            if ($kind -ceq 'outside' -and $silent -ge $suspectAt) {
                $suspectAt += $suspectS
                $top = @($seen.GetEnumerator() | Where-Object { $null -ne $_.Value[4] -and $_.Value[0] -gt $_.Value[4] } | Sort-Object { $_.Value[0] - $_.Value[4] } -Descending | Select-Object -First 3 |
                        ForEach-Object { '{0} {1} ({2:0.0} s)' -f $_.Key, $_.Value[3], ($_.Value[0] - $_.Value[4]) }) -join ', '
                $most = if ($top) { ", most CPU by $top" }
                $gotten = if ($clientRan) { "; the runner received $(Format-Received ($rxTotal - $rxSpoke)) in that time" }
                $notRead = if ($blank) { "; for $(Format-Span $blank) of it, what they did could not be read" }
                Write-Line "::notice title=$Name STUCK-suspect::no output for $(Format-Span $silent); its processes used $(Format-Activity $cpuSince $ioSince) of reading and writing in that time$most$gotten$notRead. Not stopped: it is an outside tool."
            }
            if ($quiet -ge $stallS -and -not $proc.HasExited) {
                $stalled = $true
                $elapsed = $running.Elapsed.TotalSeconds
                $why = if ($kind -ceq 'own') { "no output for $(Format-Span $quiet) (it is our own code, whose CPU use alone is no progress)" }
                else { "no output, and no gain in CPU, reading or writing, for $(Format-Span $quiet)" }
                # Nothing is printed before the stop, not even the first line
                $record = @(
                    "::error title=$Name stalled::$why, after $(Format-Span $elapsed); stopping it. The hang record is in the step's log."
                    "===== HANG RECORD: $Name ====="
                    "running:     $($Command -join ' ')"
                    "elapsed:     $(Format-Span $elapsed)"
                    "last output: $(Format-Span $sinceLine.Elapsed.TotalSeconds) ago, at $($script:lastLine.ToString('HH:mm:ss'))Z"
                    "activity:    $(Format-Activity $cpuSince $ioSince) since the last output; $(Format-Activity $cpuTotal $ioTotal) in all"
                    '----- last 40 lines -----'
                    $tail
                    '----- process tree -----'
                    Format-Tree $step
                    '===== END HANG RECORD ====='
                ) | ForEach-Object { Get-Short $_ }
                Stop-Step
                Show-Record
                break
            }
        }
        if (-not $more) { Start-Sleep -Milliseconds 100 }
    }
    $silence = Format-Span $longest
    if ($signals -and $signals.RequestedSignal) { Stop-Step }

    # A process the command left holding its output open keeps the step waiting. With nothing new for STALL_DRAIN_S seconds,
    # all that is left of the step is listed and stopped. The polls go on until then, to see what the processes that are left
    # start. Quiet time is counted in looks here too, each one 0.1 seconds. Once the step has been stopped, here, on a stall
    # or on a signal, output that is still open is held by a process that was not found. It gets STALL_DRAIN_S seconds more,
    # one time, and what it prints does not prolong that
    $quiet = 0
    [void](Read-Lines)
    while (-not $stopUnproven -and ($readers | Where-Object { -not $_.Done }).Count -gt 0) {
        if ($signals -and $signals.RequestedSignal -and -not $stepStopped) { Stop-Step; $quiet = 0; continue }
        if ((Read-Lines) -and -not $stepStopped) { $quiet = 0 }
        if ($sincePoll.Elapsed.TotalSeconds -ge $pollS) {
            $sincePoll.Restart()
            [void](Measure-Tree)
        }
        if ($quiet / 10 -ge $drainS) {
            if ($stepStopped) {
                $stopUnproven = $true
                Write-Line "::error title=$Name leftovers::its output is still open $($drainS)s after the kill, end not proven: a process that is not known as the step's holds it"
                break
            }
            $quiet = 0
            Write-Line "::notice title=$Name leftovers::the command ended, but its output stayed open for $($drainS)s with nothing new; stopping what it left running"
            if (Measure-Tree) { foreach ($l in Format-Tree $step) { Write-Line $l } } else { Write-Line "(the process list could not be read: $treeError)" }
            Stop-Step
        }
        if (-not $more) { Start-Sleep -Milliseconds 100 }
        $quiet++
    }
    Measure-Rx

    $took = Format-Span $running.Elapsed.TotalSeconds
    $used = "longest silence $silence; its processes used $(Format-Activity $cpuTotal $ioTotal); the runner received $(Format-Received $rxTotal)"
    if ($probeFailed) { $used += '; the process list could not always be read' }
    if ($lost) { $used += '; not all output could be written' }
    if ($stalled) {
        $ending = if ($stopUnproven) { "stalled, and its end is not proven, after $took" } else { "stalled after $took, and no process of this step is seen any more" }
        Write-Line "::notice title=$Name duration::$Name $ending; $used"
        $code = if ($signals -and $signals.RequestedSignal) { 128 + $signals.RequestedSignal } else { 124 }
        $own = $code
        $Host.SetShouldExit($own)
        exit $own
    }
    # One that did not end has no code of its own
    $code = if ($proc.HasExited) { $proc.ExitCode } else { 1 }
    # A step whose end is not proven, or whose output is lost, never reads green
    if (($stopUnproven -or $lost) -and $code -eq 0) { $code = 1 }
    if ($signals -and $signals.RequestedSignal) { $code = 128 + $signals.RequestedSignal }
    Write-Line "::notice title=$Name duration::$Name took $took (exit $code); $used"
    $own = $code
    $Host.SetShouldExit($own)
    exit $own
} finally {
    try {
        if ($signals -and $proc -and (-not $proc.HasExited -or $signals.RequestedSignal)) { Stop-Step }
    } finally {
        # Of a stall whose stop was cut short
        try { Show-Record } finally { if ($signals) { $signals.Dispose() } }
    }
}
} finally {
    # 128+signal when the handlers above recorded one; else this script's own code; else, interrupted before it had one with
    # no signal recorded (before the handlers exist, and on Windows), 130.
    $Host.SetShouldExit($(if ($signals -and $signals.RequestedSignal) { 128 + $signals.RequestedSignal } elseif ($null -ne $own) { $own } else { 130 }))
}
