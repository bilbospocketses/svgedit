#!/usr/bin/env bash
# Fails when an image has a high or critical vulnerability that a newer version fixes.
#
#   docker-scan.sh IMAGE
#
# Only fixable ones count: one with no fix cannot be acted on, and would block every release.
# The scanner downloads today's vulnerability list each time, so its own pinned version may
# lag. Nothing bumps that pin; change it here and in docker-images.json together.
set -euo pipefail

if [ $# -ne 1 ]; then
  echo "usage: docker-scan.sh IMAGE" >&2
  exit 2
fi

grype=ghcr.io/anchore/grype:v0.124.0@sha256:4a04a5aa499cf7b31034a7a64adc098d642ab35b76535db878503dfacf8e9a77

# The scanner reads a saved copy, so it never gets the Docker socket
dir=$(mktemp -d)
trap 'rm -r -- "$dir"' EXIT
docker save --output "$dir/image.tar" "$1"
docker run --rm --label svgedit-step=scan --volume "$dir:/scan:ro" "$grype" docker-archive:/scan/image.tar --only-fixed --fail-on high
