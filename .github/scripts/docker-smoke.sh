#!/usr/bin/env bash
# Runs an image and checks what its users rely on.
#
#   docker-smoke.sh IMAGE
#
# It publishes a free port on this machine only, and removes only the container it starts.
# Nothing here has a time limit: each wait ends when the container changes state.
set -euo pipefail

if [ $# -ne 1 ]; then
  echo "usage: docker-smoke.sh IMAGE" >&2
  exit 2
fi

id=$(docker run --detach --label svgedit-step=smoke --publish 127.0.0.1::8100 "$1") # docker-keep: svgedit:ci
trap 'docker rm --force --volumes "$id" > /dev/null' EXIT

fail() {
  echo "::error title=Docker image::$*"
  echo "----- container log -----"
  docker logs "$id"
  exit 1
}
check() { # NAME EXPECTED ACTUAL
  if [ "$2" != "$3" ]; then fail "$1: expected '$2', got '$3'"; fi
  echo "ok: $1"
}

# The image's own health check ends this: healthy, or unhealthy after its last retry
while :; do
  state=$(docker inspect --format '{{.State.Status}} {{.State.Health.Status}}' "$id")
  case $state in
    'running healthy') break ;;
    'running starting') sleep 1 ;;
    *) fail "the container did not become healthy: $state" ;;
  esac
done
echo "ok: healthy"

url="http://$(docker port "$id" 8100/tcp)"
check "/healthz" '{"status":"ok"}' "$(curl --silent --show-error "$url/healthz")"
check "/healthz under another host name" '{"status":"ok"}' \
  "$(curl --silent --show-error --header 'Host: svgedit.example' "$url/healthz")"

page=$(curl --silent --show-error "$url/")
case $page in
  *'<title>svgedit</title>'*'./Editor.js'*) echo "ok: the editor page" ;;
  *) fail "/ is not the editor page: $page" ;;
esac
status() { # PATH
  curl --silent --show-error --output /dev/null --write-out '%{http_code}' "$url/$1"
}
for file in Editor.js svgedit.css styles/tokens.css images/logo.svg extensions/ext-shapes/ext-shapes.js \
  dist/embed/index.js; do
  check "/$file" 200 "$(status "$file")"
done
# The build makes these for the browser tests, and the Dockerfile removes them
for file in tests/ tests/unit-harness.html tests/e2e/fixtures/embed-host.html tests/vendor/svgcanvas/svgcanvas.js; do
  check "/$file is not served" 404 "$(status "$file")"
done

check "PID 1" tini "$(docker exec "$id" cat /proc/1/comm)"
check "the user" node "$(docker exec "$id" id --user --name)"
check "SVGEDIT_DOCKER" 1 "$(docker exec "$id" printenv SVGEDIT_DOCKER)"
check "the saved port in the data folder" 8100 \
  "$(docker exec "$id" node -p 'JSON.parse(fs.readFileSync("/data/config.json", "utf8")).webPort')"

docker kill --signal TERM "$id" > /dev/null
check "the exit code after SIGTERM" 0 "$(docker wait "$id")"
