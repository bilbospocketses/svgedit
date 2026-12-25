#!/usr/bin/env bash
# Runs a CI step's command and stops it only when it stops making progress. It never limits total
# time: a slow runner makes a step slow, not wrong. On 2026-10-16 a 60-minute job limit killed a
# Fedora headless shard of PR #63 five seconds after its last PASS line, because a slow Fedora
# mirror had made the test image take 29 minutes to build. stall-watch.ps1 is its Windows twin.
#
#   stall-watch.sh [--log FILE] [--name NAME] [--containers KEY=VALUE] -- COMMAND [ARGS...]
#
# Progress is the same as in stall-watch.ps1: a new line of output, or the command's own processes
# doing at least STALL_IO_MIB MiB of I/O (default 4) or using at least STALL_CPU_S seconds of CPU
# (default 60) since the last line or the last such crossing. With none of these for STALL_MIN
# minutes (default 20), the step has stalled. A poll that cannot read the process list counts as
# progress, since a failed probe must never stop a step.
#
# Quiet time is counted in polls, not read from a clock: each poll without progress adds the poll
# interval, however long it really took. A clock that is set, or a machine that sleeps, thus never
# makes a step look stalled, and a busy machine finds a real stall later, but always finds it.
#
# What the runner receives is not counted, because other work on the machine receives data too.
# There is one exception. Linux hides the I/O of another user's process, such as `sudo apt-get`.
# While the command has one of those, STALL_IO_MIB MiB received by the runner counts as well.
#
# The command's stdout and stderr go to this step's output and to FILE (when given; otherwise to a
# temporary file, removed at the end). On a stall it prints a hang record (what was running, how
# long, when the last line came, the last lines, the process tree and the containers), stops the
# step's processes and its containers, and exits 124. If the command ends but its output stays open
# with nothing new for STALL_DRAIN_S seconds (default 30), all processes the step still has are
# stopped in the same way, also those that do not hold the output: TERM, 10 seconds to end, then
# KILL. If nothing holds the output open, what the command left running is left alone. A process
# that this user may not signal, such as one under sudo that ignores TERM, goes on running. Each one
# still there after the KILL is named in a warning. The step's containers are the ones carrying the label
# --containers names, which the step gives each `docker run` it starts (`--label KEY=VALUE`, a
# value made for that step). Without --containers no container is stopped: on a shared docker
# host (a box running other tabs' containers, started before or during the step) a container
# without the step's label is someone else's. Otherwise it exits with the command's own status.
# Either way it reports how long the step took and how much the runner received, as a notice, so
# slow trends show without failing anything. For this script's own tests, STALL_S overrides
# STALL_MIN in seconds, STALL_POLL_S sets the poll interval, STALL_DRAIN_S the drain's quiet
# window, and STALL_NET_DEV the file read in place of /proc/net/dev. Every number may be a
# fraction; the two windows round up to a whole second. The poll interval must be above 0.
#
# This began as a copy of bilbospocketses/streamflex's script. That one counts received bytes for
# every command, because its steps run containers whose processes are not under the command.
set -u

log=""
name="step"
containers=""
while [ $# -gt 0 ]; do
  case $1 in
    --log) log=$2; shift 2 ;;
    --name) name=$2; shift 2 ;;
    --containers) containers=$2; shift 2 ;;
    --) shift; break ;;
    *) break ;;
  esac
done
if [ $# -eq 0 ]; then
  echo "stall-watch.sh: no command given" >&2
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
io_mib=${STALL_IO_MIB:-4}
cpu_s=${STALL_CPU_S:-60}
tick=$(getconf CLK_TCK 2> /dev/null || echo 100)
if [ -n "${STALL_S:-}" ]; then stall_s=$(whole STALL_S "$STALL_S" 1) || exit 2
else stall_s=$(whole STALL_MIN "${STALL_MIN:-20}" 60) || exit 2; fi
drain_s=$(whole STALL_DRAIN_S "${STALL_DRAIN_S:-30}" 1) || exit 2
io_step=$(whole STALL_IO_MIB "$io_mib" 1048576) || exit 2
cpu_step=$(whole STALL_CPU_S "$cpu_s" "$tick") || exit 2
poll_ms=$(whole STALL_POLL_S "$poll_s" 1000) || exit 2
if [ "$poll_ms" = 0 ]; then echo "stall-watch.sh: STALL_POLL_S must be above 0: $poll_s" >&2; exit 2; fi
net_dev=${STALL_NET_DEV:-/proc/net/dev}
# What this script made, and so removes: never a log the caller named
made=()
trap 'rm -f "${made[@]}"' EXIT
if [ -z "$log" ]; then log=$(mktemp); made+=("$log"); fi
mkdir -p "$(dirname "$log")"
: > "$log"
fifo=$(mktemp -u)
made+=("$fifo")
mkfifo "$fifo"

minutes() { printf '%dm %02ds' $(( $1 / 60 )) $(( $1 % 60 )); }
mib() { printf '%d.%d MiB' $(( $1 / 1048576 )) $(( $1 % 1048576 * 10 / 1048576 )); }
# kill -0 also succeeds on a zombie, so read the state after the last ')' of /proc/PID/stat
alive() {
  local stat
  stat=$(cat "/proc/$1/stat" 2> /dev/null) || return 1
  stat=${stat##*) }
  case ${stat%% *} in Z|X) return 1 ;; esac
}
# Bytes received on every interface but loopback
rx_bytes() {
  awk 'NR > 2 { sub(/^ */, ""); split($0, f, /:[ ]*/); if (f[1] != "lo") { split(f[2], v, / +/); s += v[1] } }
       END { printf "%.0f\n", s }' "$net_dev" 2> /dev/null || echo 0
}
# Counts only increases: an interface that goes away (a container's, when it ends) takes its
# bytes out of the sum, which is not data received
rx_prev=$(rx_bytes)
rx_total=0
rx_since=0
rx_poll() {
  local now_rx delta
  now_rx=$(rx_bytes)
  delta=$(( now_rx - rx_prev ))
  rx_prev=$now_rx
  if [ "$delta" -gt 0 ]; then rx_total=$(( rx_total + delta )); rx_since=$(( rx_since + delta )); fi
}
# The command's own processes. One line each: pid:start-time, CPU ticks, and its session if that is
# the step's too. A process whose parent exits moves to another parent, so being under the command
# is not enough. Also counted are:
# - one with this run's mark in its environment, which every process the command starts inherits
# - one seen at an earlier poll (the start time tells it from a later process with its number)
# - one in a session that any of these leads, or led when the last poll still found it in use. Until
#   a session is empty its number goes to no other process
# Not found is only a process that has a cleared environment, or another user's, and whose parents
# and session leader all came and went between two polls. The work is counted only up to the last
# poll that saw the process, so what a process does after that, or all of it when it comes and goes
# between two polls, is missing from the sums
declare -A seen_cpu seen_io sessions
mark="STALL_WATCH_$$_$RANDOM$RANDOM"
tree() {
  {
    printf 'seen %s\n' "${!seen_cpu[@]}"
    printf 'session %s\n' "${!sessions[@]}"
    grep -ls "$mark=" /proc/[0-9]*/environ
    cat /proc/[0-9]*/stat 2> /dev/null
  } | awk '
    $1 == "seen" { if (NF > 1) seen[$2] = 1; next }
    $1 == "session" { if (NF > 1) led[$2] = 1; next }
    /^\/proc\// { split($0, part, "/"); marked[part[3]] = 1; next }
    { pid = $1; sub(/^.*\) /, ""); split($0, f, " ")
      ppid[pid] = f[2]; sid[pid] = f[4]; cpu[pid] = f[12] + f[13]; born[pid] = f[20] }
    END {
      for (p in led) if (!(p in ppid)) gone[p] = 1
      for (p in ppid) if ((p in marked) || ((p ":" born[p]) in seen)) keep[p] = 1
      do { grew = 0
        for (p in ppid) if (!(p in keep) && ((ppid[p] in keep) || (sid[p] in keep) || (sid[p] in gone))) {
          keep[p] = 1; grew = 1
        }
      } while (grew)
      for (p in keep) print p ":" born[p], cpu[p], ((sid[p] in keep) || (sid[p] in gone) ? sid[p] : "")
    }'
}
# Adds what each of them did since the last poll (all of it, for one seen for the first time).
# Fails when the process list could not be read
cpu_since=0
io_since=0
cpu_total=0
io_total=0
io_hidden=0
step=()
tree_poll() {
  local list key ticks session io delta
  list=$(tree)
  if [ -z "$list" ]; then return 1; fi
  io_hidden=0
  step=()
  sessions=()
  while read -r key ticks session; do
    step+=("$key")
    if [ -n "$session" ]; then sessions[$session]=1; fi
    delta=$(( ticks - ${seen_cpu[$key]:-0} ))
    seen_cpu[$key]=$ticks
    if [ "$delta" -gt 0 ]; then cpu_since=$(( cpu_since + delta )); cpu_total=$(( cpu_total + delta )); fi
    io=$(awk '/^[rw]char:/ { s += $2; n++ } END { if (n == 2) printf "%.0f", s }' "/proc/${key%%:*}/io" 2> /dev/null)
    if [ -z "$io" ]; then
      if alive "${key%%:*}"; then io_hidden=1; fi
      continue
    fi
    delta=$(( io - ${seen_io[$key]:-0} ))
    seen_io[$key]=$io
    if [ "$delta" -gt 0 ]; then io_since=$(( io_since + delta )); io_total=$(( io_total + delta )); fi
  done <<< "$list"
}
activity() { printf 'at least %d.%d s of CPU and %s' $(( $1 / tick )) $(( $1 % tick * 10 / tick )) "$(mib "$2")"; }
# The processes given by number, or every process when none is: with ps, or from /proc where there
# is no ps (a Debian container)
procs() {
  local p stat fields
  if command -v ps > /dev/null; then
    if [ $# -gt 0 ]; then ps -o pid,ppid,pgid,etime,time,stat,args -p "$(IFS=,; echo "$*")"
    else ps -eo pid,ppid,pgid,etime,time,stat,args --forest; fi
    return
  fi
  if [ $# -eq 0 ]; then set -- /proc/[0-9]*; fi
  for p in "${@#/proc/}"; do
    stat=$(cat "/proc/$p/stat" 2> /dev/null) || continue
    read -r -a fields <<< "${stat##*) }"   # state, ppid, pgrp, ...
    printf '%s ppid %s pgid %s %s: %s\n' "$p" "${fields[1]}" "${fields[2]}" "${fields[0]}" \
      "$(tr '\0' ' ' < "/proc/$p/cmdline" 2> /dev/null)"
  done
}
# Sets state and born (its start time) for process $1, both empty when it is gone. It starts no
# process, so that send leaves next to no time between the look and the signal
look_up() {
  local stat='' fields
  { IFS= read -r -d '' stat < "/proc/$1/stat"; } 2> /dev/null
  read -r -a fields <<< "${stat##*) }"
  state=${fields[0]:-}
  born=${fields[19]:-}
}
# Sends signal $1 to process $2 (pid:start-time). Fails when that process has ended, even if its
# number now belongs to another one
send() {
  look_up "${2%%:*}"
  case $state in ''|Z|X) return 1 ;; esac
  [ "$born" = "${2#*:}" ] && kill "-$1" "${2%%:*}" 2> /dev/null
}
# Sends signal $1 to every process of the step, or to every one ever seen if the process list
# cannot be read. Fails when none was left to send it to
signal_step() {
  local key none=1
  tree_poll || step=("${!seen_cpu[@]}")
  for key in "${step[@]}"; do
    if send "$1" "$key"; then none=0; fi
  done
  return "$none"
}
# Names each process of the step that still runs: the number and the program only, since arguments
# can hold secrets
name_survivors() {
  local key program left=''
  tree_poll || step=("${!seen_cpu[@]}")
  for key in "${step[@]}"; do
    look_up "${key%%:*}"
    case $state in ''|Z|X) continue ;; esac
    if [ "$born" != "${key#*:}" ]; then continue; fi
    program='?'
    { IFS= read -r program < "/proc/${key%%:*}/comm"; } 2> /dev/null
    left+="${left:+, }${key%%:*} $program"
  done
  if [ -n "$left" ]; then echo "::warning title=${name} still running::not stopped: $left"; fi
}
stop_step() {
  signal_step TERM
  sleep 10
  # More than once, because a process can start another between the look and the signal
  for _ in 1 2 3 4 5; do
    signal_step KILL || break
    sleep 0.2
  done
  name_survivors
}

start=$(date +%s)
# A session of its own, which tells its processes from the runner's
export "$mark=1"
setsid "$@" > "$fifo" 2>&1 &
cmd=$!
unset "$mark"
# The command cannot start, let alone end, before the reader below opens the pipe
look_up "$cmd"
seen_cpu[$cmd:$born]=0
sessions[$cmd]=1
tee "$log" < "$fifo" &
reader=$!
look_up "$reader"
reader_key=$reader:$born

# Quiet time in ms, and the log's size at the last poll: a change of size is new output, whatever
# the clock says
quiet=0
size=0
stalled=0
while alive "$cmd"; do
  sleep "$poll_s"
  now=$(date +%s)
  rx_poll
  probed=1
  tree_poll || probed=0
  size_was=$size
  read -r wrote size <<< "$(stat -c '%Y %s' "$log")"
  if [ "$size" != "$size_was" ] || [ "$probed" = 0 ] ||
    [ "$cpu_since" -ge "$cpu_step" ] || [ "$io_since" -ge "$io_step" ] ||
    { [ "$io_hidden" = 1 ] && [ "$rx_since" -ge "$io_step" ]; }; then
    quiet=0; cpu_since=0; io_since=0; rx_since=0
  else
    quiet=$(( quiet + poll_ms ))
  fi
  if [ "$quiet" -ge $(( stall_s * 1000 )) ] && alive "$cmd"; then
    stalled=1
    echo "::error title=${name} stalled::no output, and its processes used under ${cpu_s} s of CPU and ${io_mib} MiB of I/O, for $(minutes $(( quiet / 1000 ))), after $(minutes $(( now - start ))); stopping it. The hang record is in the step's log."
    echo "===== HANG RECORD: ${name} ====="
    echo "running:     $*"
    echo "elapsed:     $(minutes $(( now - start )))"
    echo "last output: $(minutes $(( now - wrote ))) ago, at $(date -u -d "@$wrote" +%H:%M:%SZ)"
    echo "activity:    $(activity "$cpu_since" "$io_since") since the last progress; $(activity "$cpu_total" "$io_total") in all"
    echo "----- last 40 lines -----"
    tail -n 40 "$log"
    echo "----- process tree -----"
    procs
    echo "----- containers -----"
    docker ps 2> /dev/null || echo "(no docker here)"
    if [ -n "$containers" ]; then echo "stopping the containers labeled $containers"
    else echo "stopping no containers: none were named with --containers"; fi
    echo "===== END HANG RECORD ====="
    stop_step
    if [ -n "$containers" ]; then
      docker ps -q --filter "label=$containers" 2> /dev/null | xargs -r docker kill > /dev/null 2>&1 || true
    fi
    break
  fi
done
wait "$cmd"
status=$?

# A process the command left holding the pipe open keeps the step waiting. It may finish on its own;
# with no new output for STALL_DRAIN_S seconds, all that is left of the step is named and stopped
quiet=0
while alive "$reader"; do
  sleep 1
  tree_poll || { step=(); sessions=(); }
  size_was=$size
  size=$(stat -c %s "$log")
  if [ "$size" != "$size_was" ]; then quiet=0; else quiet=$(( quiet + 1 )); fi
  if [ "$quiet" -ge "$drain_s" ]; then
    echo "::notice title=${name} leftovers::the command ended, but its output stayed open for ${drain_s}s with nothing new; stopping what it left running"
    if [ ${#step[@]} -gt 0 ]; then procs "${step[@]%%:*}"; fi
    stop_step
    send TERM "$reader_key"
    break
  fi
done
wait "$reader" 2> /dev/null
rx_poll

took=$(minutes $(( $(date +%s) - start )))
if [ "$stalled" = 1 ]; then
  echo "::notice title=${name} duration::${name} stalled and was stopped after ${took}; its processes used $(activity "$cpu_total" "$io_total"); the runner received $(mib "$rx_total")"
  exit 124
fi
echo "::notice title=${name} duration::${name} took ${took} (exit ${status}); its processes used $(activity "$cpu_total" "$io_total"); the runner received $(mib "$rx_total")"
exit "$status"
