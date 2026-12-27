#!/usr/bin/env bash
# Runs a CI step's command and stops it only when it stops making progress. It never limits total
# time: a slow runner makes a step slow, not wrong. On 2026-10-16 a 60-minute job limit killed a
# Fedora headless shard of streamflex PR #63 five seconds after its last PASS line, because a slow
# Fedora mirror had made the test image take 29 minutes to build. stall-watch.ps1 is its PowerShell
# counterpart. Several repositories use the same two files: a change to one is copied
# to the others.
#
#   stall-watch.sh --kind own|outside [--log FILE] [--name NAME] [--containers KEY=VALUE] -- COMMAND [ARGS...]
#
# --kind says whose program the step waits for, and has no default (exit 2 without it), since what
# counts as progress depends on it. It names whose code does the work: a run of our own tests is own,
# whoever starts it (pwsh, docker, npm).
# - own: our own code. Only new output is progress. A loop that burns CPU in silence is a hang.
# - outside: somebody else's program. New output is progress, and so is ANY gain in CPU, reading or
#   writing of the step's processes, however small. When a step lives on that alone, without a line,
#   for STALL_SUSPECT_MIN minutes (default 60), a notice says so, and again after each such time. It
#   is a notice only: the step is not stopped.
# With no progress for STALL_MIN minutes (default 20), the step has stalled.
#
# A reading that fails is unknown, never zero and never an end. A poll that cannot read the process
# list, or a process of the step, and sees no gain says nothing about an outside step: it is neither
# progress nor quiet time. A process whose entry is there and cannot be read still belongs to the step.
# Hidden reading and writing alone makes no poll unknown: a process whose CPU can be read, such as
# `sudo apt-get`, is judged by its CPU, or no step with one could ever stall.
#
# Quiet time is counted in polls, not read from a clock: each poll without progress adds the poll
# interval, however long it really took. A clock that is set, or a machine that sleeps, thus never
# makes a step look stalled, and a busy machine finds a real stall later, but always finds it.
#
# What the runner receives is not counted, because other work on the machine receives data too. The one
# exception is a docker or podman client in an outside step, whose work is done by processes that are
# not under it. Of that client, output and any gain in CPU count, and so do STALL_RX_MIB MiB (default
# 4) received by the runner; its own reading and writing does not, since it keeps its connection alive
# with that also when nothing happens.
#
# The step's processes are the command and everything it starts. One whose parent ends moves to
# another parent, so they are also known by this run's mark in their environment (the variable
# STALL_WATCH_<numbers>, which they inherit), by their session, and from earlier polls. Not found is
# only a process with a cleared environment, or another user's, whose parents and session leader all
# came and went between two polls. A process is always known by its number AND its start time, since
# a number is handed out again.
#
# The command's stdout and stderr go, merged into one stream, to this step's output and to FILE (when
# given; otherwise to a temporary file, removed at the end). On a stall it takes a hang record (what
# was running, how long, when the last line came, the last lines and the process tree, each line cut
# to 500 characters), stops the step, and only then prints the record: an output that nobody reads
# cannot hold up the stop, and the tree is from before it. When the stop itself has to wait, the record
# comes after that wait. Then it lists the containers, stops the step's own, and exits 124. Otherwise it
# exits with the command's own status. If the command ends but its output stays open with nothing new for
# STALL_DRAIN_S seconds (default 30), all processes the step still has are named and stopped, also
# those that do not hold the output. If nothing holds the output open, what the command left running
# is left alone.
#
# The command runs in a session of its own, so an interrupt that ends this script does not reach it.
# On SIGINT, SIGTERM, SIGHUP or SIGQUIT this script therefore stops the step as on a stall and exits
# 128+signal (130, 143, 129, 131). A further signal does not cut that short. A signal that was already
# ignored when this script started stays ignored: bash cannot trap it.
#
# The step is always stopped in the same way: TERM, up to STALL_GRACE_S seconds (default 10) to end,
# then KILL, again and again until nobody is left. Before either, every process of it is frozen
# (STOP), so that none of them can act on the end of another: a shell whose child is killed first
# would go on with its next command. A script that catches TERM does go on after it, as TERM allows:
# the grace is there for one that cleans up. The end is NOT PROVEN when only processes are left
# that this user may not signal, such as one under sudo: waiting for those proves nothing, so that is
# said at once. Nor is it when nothing changes for a whole stall window after a KILL that was taken,
# or while the process list cannot be read, or when the output is still open STALL_DRAIN_S seconds
# after the stop, held by a process that was not found; what that one prints does not prolong the wait.
# The script then says so, waits for nothing more, and
# exits 1 if the command itself ended with 0. The other exit codes stay as they are.
#
# The step's containers are the ones carrying the label --containers names, which the step gives each
# `docker run` it starts (`--label KEY=VALUE`, a value made for that step). Without --containers no
# container is stopped: on a shared docker host a container without the step's label is someone
# else's. A value without both a key and a value is refused (exit 2), since a bare key would match
# other steps' containers too. Docker is asked only once the step has been stopped, and is given up
# when it neither prints nor uses CPU for STALL_DOCKER_S seconds (default 60).
#
# In every case but an interrupt it reports how long the step took, the work of its processes and how
# much the runner received, as a notice, so slow trends show without failing anything. The work is "at
# least": what a process does after the last poll that saw it is missing. Processes are named without
# their arguments, which can hold secrets. For this script's own tests, STALL_S overrides STALL_MIN in
# seconds, STALL_POLL_S sets the poll interval, and STALL_NET_DEV the file read in place of
# /proc/net/dev. Every number may be a fraction; the windows round up to a whole second. The poll
# interval, the stall window and the suspect time must be above 0. STALL_SUSPECT_S overrides STALL_SUSPECT_MIN
# in seconds.
#
# A line that cannot be written is lost, and the watching and the stop go on. If tee could not write all of
# the output, a command that ended with 0 exits 1, and the duration line says so. A reader that went away,
# as in a pipe to `head`, is no such error: the command keeps its own code. Lines of this script's own that
# are lost do not change the code either. There stall-watch.ps1 differs: when a command that printed nothing
# ended with 0, its terminal was gone and a child it left had to be stopped, the .ps1 exits 1, this script 0.
#
# What it does not promise. While nobody reads its output and that stays open (a paused terminal), it waits
# at its next write, and acts on no stall and no signal while it waits there. If this script itself gets KILL, or the machine
# can start no process, the step runs on unwatched. A program whose main thread has ended counts as ended.
# With no room left for the log, a step that prints can be stopped as silent. A line of hundreds of MB without
# an end is held or printed whole. For stall-watch.ps1 also: after a stall a container of its step can run
# on; a caller that pipes it inside PowerShell and is interrupted kills it; and on Windows an unexpected
# error in its loop ends it red and leaves the step. None of these ends green by itself, and none signals a
# stranger.
set -u
# Whoever reads this script's output may go away, and the signal for that would end it and leave the step
# alone. Caught, not ignored: what is ignored here would be ignored in the step too
trap : PIPE

log=""
name="step"
kind=""
containers=""
while [ $# -gt 0 ]; do
  case $1 in
    --log|--name)
      if [ $# -lt 2 ]; then echo "stall-watch.sh: $1 needs a value" >&2; exit 2; fi
      if [ "$1" = --log ]; then log=$2; else name=$2; fi
      shift 2 ;;
    --kind) kind=${2:-}; shift; if [ $# -gt 0 ]; then shift; fi ;;
    --containers)
      containers=${2:-}
      case $containers in
        [!=]*=?*) ;;
        *) echo "stall-watch.sh: --containers needs KEY=VALUE, not '$containers'" >&2; exit 2 ;;
      esac
      shift 2 ;;
    --) shift; break ;;
    *) break ;;
  esac
done
if [ $# -eq 0 ]; then
  echo "stall-watch.sh: no command given" >&2
  exit 2
fi

case $kind in
  own|outside) ;;
  *) echo "stall-watch.sh: whose program is it? --kind own or --kind outside is needed, not '$kind'" >&2; exit 2 ;;
esac
# There was a floor under what counts as progress. Nobody may rely on one that is not there
if [ -n "${STALL_CPU_S:-}${STALL_IO_MIB:-}" ]; then
  echo "stall-watch.sh: STALL_CPU_S and STALL_IO_MIB are gone: any gain is progress for --kind outside, and none is for --kind own" >&2
  exit 2
fi

# $2 times $3, rounded up to a whole number: bash has no fractions, and a limit rounded down to 0
# would count every poll as progress. $1 names the setting if $2 is not a number
whole() {
  awk -v n="$2" -v by="$3" 'BEGIN {
    if (n !~ /^([0-9]+[.]?[0-9]*|[.][0-9]+)([eE][-+]?[0-9]+)?$/) exit 1
    v = n * by; w = int(v); printf "%.0f", (w < v ? w + 1 : w) }' && return
  echo "stall-watch.sh: $1 is not a number: $2" >&2
  return 1
}
poll_s=${STALL_POLL_S:-5}
tick=$(getconf CLK_TCK 2> /dev/null || echo 100)
if [ -n "${STALL_S:-}" ]; then stall_s=$(whole STALL_S "$STALL_S" 1) || exit 2
else stall_s=$(whole STALL_MIN "${STALL_MIN:-20}" 60) || exit 2; fi
if [ "$stall_s" = 0 ]; then
  echo "stall-watch.sh: STALL_MIN and STALL_S must be above 0: every step would be stopped at its first poll" >&2
  exit 2
fi
if [ -n "${STALL_SUSPECT_S:-}" ]; then suspect_s=$(whole STALL_SUSPECT_S "$STALL_SUSPECT_S" 1) || exit 2
else suspect_s=$(whole STALL_SUSPECT_MIN "${STALL_SUSPECT_MIN:-60}" 60) || exit 2; fi
if [ "$suspect_s" = 0 ]; then
  echo "stall-watch.sh: STALL_SUSPECT_MIN and STALL_SUSPECT_S must be above 0: a notice at every poll says nothing" >&2
  exit 2
fi
drain_s=$(whole STALL_DRAIN_S "${STALL_DRAIN_S:-30}" 1) || exit 2
grace_s=$(whole STALL_GRACE_S "${STALL_GRACE_S:-10}" 1) || exit 2
docker_s=$(whole STALL_DOCKER_S "${STALL_DOCKER_S:-60}" 1) || exit 2
rx_step=$(whole STALL_RX_MIB "${STALL_RX_MIB:-4}" 1048576) || exit 2
poll_ms=$(whole STALL_POLL_S "$poll_s" 1000) || exit 2
if [ "$poll_ms" = 0 ]; then echo "stall-watch.sh: STALL_POLL_S must be above 0: $poll_s" >&2; exit 2; fi
net_dev=${STALL_NET_DEV:-/proc/net/dev}

# What this script made, and so removes: never a log the caller named
made=()
trap 'rm -f "${made[@]}"' EXIT
if [ -z "$log" ]; then log=$(mktemp); made+=("$log"); fi
mkdir -p "$(dirname "$log")"
: > "$log"
# Opened once, and from here on known by that: a step may remove its log or put another file in its place,
# and what tee writes is still seen
exec {log_fd}< "$log" || exit 2
log=/proc/$$/fd/$log_fd
fifo=$(mktemp -u)
made+=("$fifo")
mkfifo "$fifo"
asked=$(mktemp)
made+=("$asked")

# Sets clock to the seconds since the machine started. A duration taken from the clock on the wall would
# be wrong, even negative, when that is set. A reading that fails changes nothing, and the first good one
# is the start of all durations
clock=0
start=""
spoke=""
read_clock() {
  local now=""
  { read -r now _ < /proc/uptime; } 2> /dev/null
  if [ -z "$now" ]; then return; fi
  clock=${now%.*}
  start=${start:-$clock}
  spoke=${spoke:-$clock}
}
minutes() { printf '%dm %02ds' $(( $1 / 60 )) $(( $1 % 60 )); }
mib() { printf '%d.%d MiB' $(( $1 / 1048576 )) $(( $1 % 1048576 * 10 / 1048576 )); }
activity() { printf 'at least %d.%d s of CPU and %s' $(( $1 / tick )) $(( $1 % tick * 10 / tick )) "$(mib "$2")"; }

# Sets state, born (the start time) and used (the CPU ticks) for process $1; fails when they cannot be
# read. bash reads /proc itself: that leaves next to no time between a look and a signal, and a signal
# to this script's whole group would end a `cat`
look_up() {
  local stat="" f
  state="" born="" used=""
  { IFS= read -r -d '' stat < "/proc/$1/stat"; } 2> /dev/null
  [ -n "$stat" ] || return 1
  read -r -a f <<< "${stat##*) }"   # what follows the name: state, ppid, pgrp, session, ...
  [ "${#f[@]}" -ge 20 ] || return 1
  state=${f[0]} born=${f[19]} used=$(( f[11] + f[12] ))
}
# Whether process $1 (pid:start-time) is seen to run, and is not a later one with its number
same() {
  [ -n "${1#*:}" ] || return 1
  look_up "${1%%:*}" || return 1
  [ "$born" = "${1#*:}" ] || return 1
  case $state in Z|X) return 1 ;; esac
}
# Whether process $1 (pid:start-time) is seen to have ended: it has no entry any more, or is a zombie,
# or its number is another one's. An entry that is there and cannot be read says nothing: then neither
# this nor `same` holds. Of a child whose start time is not known (pid:), bash itself knows it
ended() {
  state="" born="" used=""
  if [ -z "${1%%:*}" ]; then return 0; fi
  if [ -z "${1#*:}" ]; then if child_runs "${1%%:*}"; then return 1; else return 0; fi; fi
  if ! look_up "${1%%:*}"; then
    if [ -e "/proc/${1%%:*}" ]; then return 1; else return 0; fi
  fi
  if [ "$born" != "${1#*:}" ]; then return 0; fi
  case $state in Z|X) return 0 ;; esac
  return 1
}
# Whether $1 is the number of a child of this script that bash has not seen to end. bash gives up a
# child's number only when it takes note of the end, so until then it is no other process's
child_runs() { [[ $'\n'$(jobs -rp)$'\n' == *$'\n'"$1"$'\n'* ]]; }
# Reads the start time of process $1, which this script has just started, into born. One read: when that
# fails, born stays empty, the child is noted as pid: , and learn asks again. Nothing waits for it here,
# since a signal is held back until the child is noted
meet() { look_up "$1" || true; }
# Asks again for the start time of the child in the variable named $1, when that is not known. That the
# child still runs AFTER the read shows that the number was still its own
learn() {
  local -n child=$1
  if [ -z "${child%%:*}" ] || [ -n "${child#*:}" ]; then return; fi
  if look_up "${child%%:*}" && child_runs "${child%%:*}"; then child=${child%%:*}:$born; fi
}
# A signal to this script that comes between the start of a child and the note of its number and start
# time would find a child that nobody knows of. So starting is 1 for that long, a signal is then only
# noted in pending, and noted, which ends that time, acts on it
starting=0
pending=""
noted() {
  starting=0
  if [ -n "$pending" ]; then interrupted "${pending% *}" "${pending#* }"; fi
}
# Sends signal $1 to process $2 (pid:start-time). Says 1 when the kill failed, and 2 when none was tried,
# since the process has ended, is another one, or cannot be read
send() {
  same "$2" || return 2
  kill "-$1" "${2%%:*}" 2> /dev/null || return 1
}

# Pauses $1 seconds. bash holds a trap back until a foreground command ends, but `wait` returns at
# once, so a signal to this script alone is acted on now and not at the next poll
napper=":"
nap() {
  starting=1
  sleep "$1" > /dev/null 2>&1 &
  meet "$!"
  napper=$!:$born
  noted
  wait "${napper%%:*}" 2> /dev/null || end_nap
  napper=":"
}
end_nap() {
  learn napper
  if send TERM "$napper"; then wait "${napper%%:*}" 2> /dev/null; fi
}

# Bytes received on every interface but loopback. Fails when they cannot be read, or the file has not even
# its head
rx_bytes() {
  awk 'NR > 2 { sub(/^ */, ""); split($0, f, /:[ ]*/); if (f[1] != "lo") { split(f[2], v, / +/); s += v[1] } }
       END { if (NR < 2) exit 1; printf "%.0f\n", s }' "$net_dev" 2> /dev/null
}
# Counts only increases: an interface that goes away (a container's, when it ends) takes its bytes out of
# the sum, which is not data received. A reading that fails changes nothing, and the first good one is only
# the start. rx_known: two could be compared; rx_missed: one failed
rx_prev=""
rx_known=0
rx_missed=0
rx_total=0
rx_since=0
rx_poll() {
  local now_rx delta
  if ! now_rx=$(rx_bytes); then rx_missed=1; return; fi
  if [ -n "$rx_prev" ]; then
    rx_known=1
    delta=$(( now_rx - rx_prev ))
    if [ "$delta" -gt 0 ]; then rx_total=$(( rx_total + delta )); rx_since=$(( rx_since + delta )); fi
  fi
  rx_prev=$now_rx
}
# $1 received bytes in words: a reading that failed, or that has nothing to be compared with, is no 0
received() {
  if [ "$rx_known" = 0 ]; then printf 'an unknown amount'
  elif [ "$rx_missed" = 1 ]; then printf 'at least %s' "$(mib "$1")"
  else mib "$1"; fi
}
rx_poll

# The list of the step's processes, by the four ways the header names. The last way needs what earlier
# looks found: seen_cpu has every process ever found, and led the sessions they lead, or led when the
# last look still found one in use. Until a session is empty its number goes to no other process.
# One line each: pid:start-time, CPU ticks, whether it is a docker client, and its program; then the
# sessions; then `complete`, without which the list says nothing: a reader that a signal ended leaves
# processes out
declare -A seen_cpu seen_io seen_name cpu_by
mark="STALL_WATCH_$$_$RANDOM$RANDOM"
led=()
census() {
  {
    printf 'seen %s\n' "${!seen_cpu[@]}"
    printf 'session %s\n' "${led[@]}"
    grep -ls "$mark=" /proc/[0-9]*/environ
    [ $? -lt 126 ] || exit
    cat /proc/[0-9]*/stat 2> /dev/null
    [ $? -lt 126 ] && echo complete
  } | awk -v self="$$" '
    $1 == "seen" { if (NF > 1) { seen[$2] = 1; split($2, part, ":"); known[part[1]] = 1 } next }
    $1 == "session" { if (NF > 1) led[$2] = 1; next }
    $1 == "complete" { complete = 1; next }
    /^\/proc\// { split($0, part, "/"); marked[part[3]] = 1; next }
    { pid = $1; program = $0; sub(/^[^(]*[(]/, "", program); sub(/[)][^)]*$/, "", program)
      sub(/^.*\) /, ""); split($0, f, " ")
      if (f[1] == "Z" || f[1] == "X" || pid == self) next
      ppid[pid] = f[2]; sid[pid] = f[4]; cpu[pid] = f[12] + f[13]; born[pid] = f[20]
      remote[pid] = (program ~ /^(docker|podman)/); called[pid] = program }
    END {
      if (!complete || NR == 0) exit
      for (p in led) if (!(p in ppid)) gone[p] = 1
      for (p in ppid) if ((p in marked) || ((p ":" born[p]) in seen)) keep[p] = 1
      do { grew = 0
        # The second: a parent of the step that is there, or was a moment ago, and could not be read
        for (p in ppid) if (!(p in keep) && ((ppid[p] in keep) || ((ppid[p] in known) && !(ppid[p] in ppid)) ||
          (sid[p] in keep) || (sid[p] in gone))) {
          keep[p] = 1; grew = 1
        }
      } while (grew)
      for (p in keep) {
        print "process", p ":" born[p], cpu[p], remote[p], called[p]
        if ((sid[p] in keep) || (sid[p] in gone)) lead[sid[p]] = 1
      }
      for (s in lead) print "session", s
      print "complete"
    }'
}
# Puts the step's processes that run into step (their CPU ticks into step_cpu, and 1 into step_client
# for a docker or podman client; step_remote says whether there is one). Fails, and leaves
# everything as it was, when the list could not be read. Each array is set in one go, so a signal in
# between finds no half of one
step=()
step_cpu=()
step_client=()
step_remote=0
find_step() {
  local list what one ticks remote called found=() cpu=() clients=() sessions=() any=0 was=$cmd
  learn cmd
  if [ "$cmd" != "$was" ]; then
    seen_cpu[$cmd]=${seen_cpu[$was]:-0}
    unset "seen_cpu[$was]"
  fi
  list=$(trap '' INT TERM HUP QUIT; census)
  case $list in *complete) ;; *) return 1 ;; esac
  while read -r what one ticks remote called; do
    case $what in
      process)
        found+=("$one") cpu+=("$ticks") clients+=("$remote")
        seen_name[$one]=$called
        if [ "$remote" = 1 ]; then any=1; fi
        if [ -z "${seen_cpu[$one]:-}" ]; then seen_cpu[$one]=0; fi ;;
      session) sessions+=("$one") ;;
    esac
  done <<< "$list"
  led=("${sessions[@]}")
  step_cpu=("${cpu[@]}")
  step_client=("${clients[@]}")
  step=("${found[@]}")
  step_remote=$any
}
# Sets io to what process $1 has read and written, or to nothing when that is hidden
read_io() {
  local what value n=0 sum=0
  io=""
  { while read -r what value; do
      case $what in rchar:|wchar:) sum=$(( sum + value )); n=$(( n + 1 )) ;; esac
    done < "/proc/$1/io"; } 2> /dev/null
  if [ "$n" = 2 ]; then io=$sum; fi
}
# Adds what each of them did since the last poll (all of it, for one seen for the first time), and sets
# moved when any of them did anything. Fails when the process list could not be read, or lacks a process
# of the step that is not seen to have ended: then what that one did is unknown
cpu_since=0
io_since=0
cpu_total=0
io_total=0
moved=0
tree_poll() {
  local i key delta unread=0
  local -A listed=()
  moved=0
  find_step || return 1
  for i in "${!step[@]}"; do
    key=${step[i]}
    delta=$(( step_cpu[i] - ${seen_cpu[$key]:-0} ))
    seen_cpu[$key]=${step_cpu[i]}
    listed[$key]=1
    if [ "$delta" -gt 0 ]; then
      moved=1
      cpu_since=$(( cpu_since + delta )); cpu_total=$(( cpu_total + delta ))
      cpu_by[$key]=$(( ${cpu_by[$key]:-0} + delta ))
    fi
    read_io "${key%%:*}"
    if [ -z "$io" ]; then
      if ! ended "$key"; then seen_io[$key]=${seen_io[$key]:-"?"}; fi
      continue
    fi
    # What it did while that could not be read is not known, and no gain of this moment
    if [ "${seen_io[$key]:-0}" = "?" ]; then seen_io[$key]=$io; fi
    delta=$(( io - ${seen_io[$key]:-0} ))
    seen_io[$key]=$io
    if [ "$delta" -gt 0 ]; then
      # Of a docker or podman client this is no progress; what the runner receives is, in the main loop
      if [ "${step_client[i]}" != 1 ]; then moved=1; fi
      io_since=$(( io_since + delta )); io_total=$(( io_total + delta ))
    fi
  done
  for key in "${!seen_cpu[@]}"; do
    if [ -n "${listed[$key]:-}" ]; then continue; fi
    if ended "$key"; then unset "seen_cpu[$key]" "seen_io[$key]"; else unread=1; fi
  done
  return "$unread"
}
# The three processes that used most CPU since the last output, as "pid program (seconds)"
busiest() {
  local key
  for key in "${!cpu_by[@]}"; do echo "${cpu_by[$key]} ${key%%:*} ${seen_name[$key]:-?}"; done | sort -rn | head -n 3 |
    awk -v tick="$tick" '{ used = $1 / tick; pid = $2; $1 = $2 = ""; sub(/^ +/, "")
      printf "%s%s %s (%.1f s)", (NR > 1 ? ", " : ""), pid, $0, used }'
}
# The processes given by number, or every process when none is: with ps, or from /proc where there is
# no ps (a Debian container). The program only, never its arguments
procs() {
  local p stat fields program
  if command -v ps > /dev/null; then
    if [ $# -gt 0 ]; then ps -o pid,ppid,pgid,sid,etime,time,stat,comm -p "$(IFS=,; echo "$*")"
    else ps -eo pid,ppid,pgid,sid,etime,time,stat,comm --forest; fi
    return
  fi
  if [ $# -eq 0 ]; then set -- /proc/[0-9]*; fi
  for p in "${@#/proc/}"; do
    stat=$(cat "/proc/$p/stat" 2> /dev/null) || continue
    read -r -a fields <<< "${stat##*) }"   # state, ppid, pgrp, session, ...
    program=${stat#*\(}
    printf '%s ppid %s pgid %s sid %s %s: %s\n' "$p" "${fields[1]}" "${fields[2]}" "${fields[3]}" "${fields[0]}" "${program%)*}"
  done
}

# Whether the end of everything was seen; a step whose end is not proven never reads green
unproven=0
# Whether tee could not write all of the output; such a step never reads green either
lost=0
# Looks once: puts the step's processes into left, as pid:start-time, and into who, as "pid program
# (start time)". That is every one that was ever found and is not seen to have ended: one whose entry
# cannot be read counts, and who says so. When the whole list cannot be read, known says that
look() {
  local key note
  known=1
  find_step || known=0
  left=()
  who=""
  blind=1
  for key in "${!seen_cpu[@]}"; do
    if ended "$key"; then unset "seen_cpu[$key]"; continue; fi
    note=""
    if same "$key"; then blind=0; else note=", cannot be read"; fi
    left+=("$key")
    born=${key#*:}
    who+="${who:+, }${key%%:*} ${seen_name[$key]:-?} (start ${born:-unknown}${note})"
  done
  if [ -n "$who" ]; then who="${#left[@]} process(es): $who"; fi
  if [ "$known" = 0 ]; then who+="${who:+, and }others, since the process list cannot be read"; fi
}
# Sends signal $1 to the processes in left. One whose kill failed and that still runs refuses it: this user
# may not signal it. One that cannot be read gets none, since it may be another by now, and refuses nothing
declare -A refused=()
send_left() {
  local key
  for key in "${left[@]}"; do
    send "$1" "$key"
    if [ $? = 1 ] && same "$key"; then refused[$key]=1; fi
  done
}
# Looks, and freezes what it finds, until a look finds nobody that is not frozen: a process can start
# another between the look and its STOP, and a frozen one cannot
freeze_step() {
  local key new=1
  local -A frozen=()
  while [ "$new" = 1 ]; do
    new=0
    look
    for key in "${left[@]}"; do
      if [ -n "${frozen[$key]:-}${refused[$key]:-}" ]; then continue; fi
      if send STOP "$key"; then frozen[$key]=1; new=1
      elif [ $? = 1 ] && same "$key"; then refused[$key]=1; fi
    done
  done
}
# No process that is left alone may stay frozen. unproven comes last: a signal after it repeats no stop, so
# by then all must be let go on and named
give_up() {
  send_left CONT
  echo "::error title=${name} stop::$1, end not proven: $who"
  unproven=1
}
# The one way the step is stopped. Fails, and sets unproven, when only processes are left that refuse
# the signal, or when nothing has changed for the stall window. The time is counted in looks, like all
# quiet time. stopped says that nobody who was known of the step is left
stopped=0
stop_step() {
  local key waiting state quiet=0 grace=$(( grace_s * 1000 )) early=$(( stall_s < 20 ? stall_s * 500 : 10000 )) pause=200
  local -A states=()
  refused=()
  if [ "$grace" -gt 0 ]; then
    # Each finds its TERM waiting when it goes on
    freeze_step
    send_left TERM
    send_left CONT
  fi
  while :; do
    if [ "$grace" -gt 0 ]; then look; else freeze_step; fi
    if [ "$known" = 1 ] && [ "${#left[@]}" -eq 0 ]; then stopped=1; return 0; fi
    if [ "$grace" -le 0 ]; then send_left KILL; fi
    waiting=0
    for key in "${left[@]}"; do
      if [ -z "${refused[$key]:-}" ]; then waiting=1; fi
    done
    if [ "$known" = 1 ] && [ "$waiting" = 0 ]; then
      give_up "this user may not kill it"
      return 1
    fi
    if [ "$grace" -gt 0 ]; then
      grace=$(( grace - 200 ))
      nap 0.2
      continue
    fi
    # Only a state that was never seen in this stop is a change: one that goes to and fro would keep it waiting for ever.
    # Sorted, since the order of left says nothing
    state="$known $(printf '%s\n' "${left[@]}" | sort)"
    if [ -n "${states[$state]:-}" ]; then quiet=$(( quiet + pause )); else states[$state]=1; quiet=0; fi
    if [ "$early" -gt 0 ] && [ "$quiet" -ge "$early" ]; then
      early=0
      echo "::notice title=${name} stop::still there after the kill: $who; waiting until nothing has changed for $(minutes "$stall_s"), then giving up"
    fi
    if [ "$quiet" -ge $(( stall_s * 1000 )) ]; then
      if [ "$blind" = 0 ]; then give_up "still running after the kill"; else give_up "not seen to end after the kill"; fi
      return 1
    fi
    if [ "$quiet" -ge 10000 ]; then pause=1000; nap 1; else pause=200; nap 0.2; fi
  done
}

# Waits until tee has read the output to its end. Fails when it is still open after STALL_DRAIN_S
# looks, a second apart, with nothing new. The polls go on, to find what the processes that are left
# start. Once the step has been stopped, on a stall, on a signal or here, whoever still holds the output
# was not found. It gets STALL_DRAIN_S looks more, one time: held counts them, what it prints does not
# prolong them, and a signal that comes meanwhile does not start them again
reader=":"
size=0
held=0
# Sets size to the log's size. A reading that fails changes nothing: it is no new output
log_size() {
  local now
  if now=$(stat -L -c %s "$log" 2> /dev/null); then size=$now; fi
}
output_ends() {
  local was quiet=0
  nap 0.1
  while ! ended "$reader"; do
    nap 1
    tree_poll
    was=$size
    log_size
    if [ "$stopped" = 1 ]; then held=$(( held + 1 )); quiet=$held
    elif [ "$size" != "$was" ]; then quiet=0
    else quiet=$(( quiet + 1 )); fi
    if [ "$quiet" -ge "$drain_s" ] && ! ended "$reader"; then return 1; fi
  done
  return 0
}
# After the step has been stopped: open output is held by somebody this script did not find
check_output() {
  if [ "$unproven" = 1 ] || output_ends; then return; fi
  unproven=1
  echo "::error title=${name} leftovers::the output is still open ${drain_s}s after the kill, end not proven: a process that is not known as the step's holds it"
}
# tee has read everything there is, or never will; then it is ended, by KILL, since it ignores TERM. It is
# only waited for once it has ended. One that ended by itself, and with an error, could not write everything
end_reader() {
  local i killed=0
  learn reader
  if send KILL "$reader"; then
    killed=1
    for (( i = 0; i < 10; i++ )); do
      if ended "$reader"; then break; fi
      nap 0.1
    done
  fi
  if [ "$reader" != ":" ] && ended "$reader"; then
    wait "${reader%%:*}" 2> /dev/null || lost=$(( 1 - killed ))
  fi
}

# Runs docker with these arguments and leaves its output in $asked. It gets a session of its own, so
# that a second Ctrl+C does not end it. One that hangs is given up, and docker is not asked again
asker=":"
docker_hung=0
ask_docker() {
  local now worked="" bytes="" last="" quiet=0 status
  [ "$docker_hung" = 0 ] || return 124
  starting=1
  setsid docker "$@" > "$asked" 2> /dev/null &
  meet "$!"
  asker=$!:$born
  noted
  while learn asker; ! ended "$asker"; do
    # A reading that fails changes nothing: it is no sign of life
    worked=${used:-$worked}
    now=$(stat -c %s "$asked" 2> /dev/null) && bytes=$now
    now="$worked $bytes"
    if [ "$now" = "$last" ]; then quiet=$(( quiet + 200 )); else last=$now; quiet=0; fi
    if [ "$quiet" -ge $(( docker_s * 1000 )) ]; then
      end_asker
      docker_hung=1
      echo "::warning title=${name} containers::docker $1 did not answer for ${docker_s}s; gave up on docker"
      return 124
    fi
    nap 0.2
  done
  wait "${asker%%:*}"
  status=$?
  asker=":"
  return "$status"
}
end_asker() {
  learn asker
  send KILL "$asker"
  asker=":"
}
# Only containers with the step's own label, and none without one
stop_containers() {
  local ids=()
  [ -n "$containers" ] || return
  if ask_docker ps -q --filter "label=$containers"; then
    mapfile -t ids < "$asked"
    if [ "${#ids[@]}" -eq 0 ] || ask_docker kill "${ids[@]}"; then return; fi
  fi
  echo "::warning title=${name} containers::the containers labeled $containers were not all seen to stop; they can still be running"
}

# The hang record of a stall, from before the stop, until it has been printed
record=""
tell_record() {
  if [ -n "$record" ]; then printf '%s\n' "$record"; fi
  record=""
}
# Cuts each line it reads to 500 characters. The first cut is in bytes, of which a character has at most 4,
# so that bash never gets a line of many MB
short() {
  local line
  tr -d '\0' | cut -b -2000 | while IFS= read -r line || [ -n "$line" ]; do printf '%s\n' "${line:0:500}"; done
}

# SIG$1 arrived: stops the step and exits with $2. Until the command is known, its own start and that
# of tee included, the signal is only noted, and the start below acts on it; so it is while any other
# child is being started
cmd=":"
interrupted() {
  local ending
  if [ "$cmd" = ":" ] || [ "$starting" = 1 ]; then pending="$1 $2"; return; fi
  # From here a signal starts nothing again. It is not ignored, or what runs below would ignore it too
  trap : INT TERM HUP QUIT
  # This one is being acted on: the pauses below must not act on it again
  pending=""
  # Whoever read this output may be gone, and that must not end the cleanup
  trap '' PIPE
  end_nap
  end_asker
  {
    # A stop that was given up is not tried again
    if [ "$unproven" = 0 ] && stop_step; then check_output; fi
    # Of a stall whose stop this signal cut short
    tell_record
    stop_containers
    end_reader
    if [ "$unproven" = 1 ]; then ending="its end is not proven"; else ending="no process of this step is seen any more"; fi
    read_clock
    echo "::notice title=${name} interrupted::SIG$1 after $(minutes $(( clock - start ))); ${ending}"
  } 2> /dev/null
  exit "$2"
}
# Until here a signal ends this script in the normal way, with nothing started yet
trap 'interrupted INT 130' INT
trap 'interrupted TERM 143' TERM
trap 'interrupted HUP 129' HUP
trap 'interrupted QUIT 131' QUIT

read_clock
if [ -n "$pending" ]; then exit "${pending#* }"; fi
# tee outlives the step, whatever comes to this script's process group: without it a tool of the step would
# end at its next line, and the shell would run its next command
( trap '' TERM HUP PIPE; exec tee "$log" ) < "$fifo" &
meet "$!"
reader=$!:$born
# A session of its own, which tells its processes from the runner's
export "$mark=1"
setsid "$@" > "$fifo" 2>&1 {log_fd}<&- &
unset "$mark"
meet "$!"
seen_cpu[$!:$born]=0
led=("$!")
cmd=$!:$born
# Acts on a signal that came before cmd was known
noted

# In ms: quiet, without progress; silent, without output; and blank, the part of silent in which what
# the processes did could not be read. A change of the log's size is new output, whatever the clock says.
# longest is the most that silent ever was: counted in polls like quiet, so it says how close the step
# came to being stopped. rx_spoke is what the runner had received at the last output, and client_ran
# whether a docker or podman client was seen since
rx_spoke=$rx_total
client_ran=0
quiet=0
silent=0
blank=0
suspect_at=$(( suspect_s * 1000 ))
longest=0
stalled=0
while ! ended "$cmd"; do
  nap "$poll_s"
  read_clock
  rx_poll
  probed=1
  tree_poll || probed=0
  if [ "$step_remote" = 1 ]; then client_ran=1; fi
  size_was=$size
  log_size
  if [ "$size" != "$size_was" ]; then
    spoke=$clock
    quiet=0; silent=0; blank=0; suspect_at=$(( suspect_s * 1000 ))
    cpu_since=0; io_since=0; rx_since=0; cpu_by=()
    rx_spoke=$rx_total; client_ran=0
  else
    silent=$(( silent + poll_ms ))
    if [ "$silent" -gt "$longest" ]; then longest=$silent; fi
    if [ "$kind" = own ]; then quiet=$(( quiet + poll_ms ))
    elif [ "$moved" = 1 ]; then quiet=0; rx_since=0
    elif [ "$probed" = 0 ]; then blank=$(( blank + poll_ms ))
    elif [ "$step_remote" = 1 ] && [ "$rx_since" -ge "$rx_step" ]; then quiet=0; rx_since=0
    else quiet=$(( quiet + poll_ms )); fi
  fi
  if [ "$kind" = outside ] && [ "$silent" -ge "$suspect_at" ]; then
    suspect_at=$(( suspect_at + suspect_s * 1000 ))
    unread=""
    if [ "$blank" -gt 0 ]; then unread="; for $(minutes $(( blank / 1000 ))) of it, what they did could not be read"; fi
    received=""
    if [ "$client_ran" = 1 ]; then received="; the runner received $(received $(( rx_total - rx_spoke ))) in that time"; fi
    top=$(busiest)
    echo "::notice title=${name} STUCK-suspect::no output for $(minutes $(( silent / 1000 ))); its processes used $(activity "$cpu_since" "$io_since") of reading and writing in that time${top:+, most CPU by $top}${received}${unread}. Not stopped: it is an outside tool."
  fi
  if [ "$quiet" -ge $(( stall_s * 1000 )) ] && ! ended "$cmd"; then
    stalled=1
    if [ "$kind" = own ]; then why="no output for $(minutes $(( quiet / 1000 ))) (it is our own code, whose CPU use alone is no progress)"
    else why="no output, and no gain in CPU, reading or writing, for $(minutes $(( quiet / 1000 )))"; fi
    # Nothing is printed before the stop, not even this first line, which needs no other program
    record="::error title=${name} stalled::${why}, after $(minutes $(( clock - start ))); stopping it. The hang record is in the step's log."
    record+=$'\n'$(
      trap '' INT TERM HUP QUIT
      {
        echo "===== HANG RECORD: ${name} ====="
        echo "running:     $*"
        echo "elapsed:     $(minutes $(( clock - start )))"
        echo "last output: $(minutes $(( clock - spoke ))) ago, at $(date -u -r "$log" +%H:%M:%SZ)"
        echo "activity:    $(activity "$cpu_since" "$io_since") since the last output; $(activity "$cpu_total" "$io_total") in all"
        echo "----- last 40 lines -----"
        tail -n 40 "$log"
        echo "----- process tree -----"
        procs
        echo "===== END HANG RECORD ====="
      } | short
    )
    stop_step
    tell_record
    # Docker comes last: it can hang, and must not keep a hung step alive
    echo "----- containers, after the stop -----"
    ask_docker ps
    case $? in
      0) cat "$asked" ;;
      124) ;;
      127) echo "(no docker here)" ;;
      *) echo "(docker ps failed)" ;;
    esac
    if [ -n "$containers" ]; then echo "stopping the containers labeled $containers"
    else echo "stopping no containers: none were named with --containers"; fi
    stop_containers
    break
  fi
done
# Waited for only once it has ended, so that this returns at once: a command that cannot be killed
# would hold it for as long as it runs
status=1
if ended "$cmd"; then
  wait "${cmd%%:*}"
  status=$?
fi

# A process the command left holding the pipe open keeps the step waiting. It may finish on its own;
# with no new output for STALL_DRAIN_S seconds, all that is left of the step is named and stopped. After
# a stall that has been done
if [ "$stopped" = 1 ]; then
  check_output
elif [ "$unproven" = 0 ] && ! output_ends; then
  echo "::notice title=${name} leftovers::the command ended, but its output stayed open for ${drain_s}s with nothing new; stopping what it left running"
  look
  if [ "${#left[@]}" -gt 0 ]; then procs "${left[@]%%:*}"; fi
  if stop_step; then check_output; fi
fi
end_reader
rx_poll

read_clock
took=$(minutes $(( clock - start )))
used="longest silence $(minutes $(( longest / 1000 ))); its processes used $(activity "$cpu_total" "$io_total"); the runner received $(received "$rx_total")"
if [ "$lost" = 1 ]; then used+="; not all output could be written"; fi
if [ "$stalled" = 1 ]; then
  if [ "$unproven" = 1 ]; then ending="stalled, and its end is not proven, after ${took}"
  else ending="stalled after ${took}, and no process of this step is seen any more"; fi
  echo "::notice title=${name} duration::${name} ${ending}; ${used}"
  exit 124
fi
if [ "$unproven$lost" != 00 ] && [ "$status" = 0 ]; then status=1; fi
echo "::notice title=${name} duration::${name} took ${took} (exit ${status}); ${used}"
exit "$status"
