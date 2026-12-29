#!/usr/bin/env bash
# Draws the app's icons, svgedit.ico and svgedit.png, from the editor's logo into a new temporary
# folder, and prints its path. Run it by hand when the logo changes, look at the result, then copy
# both files to launcher/assets and commit them. docs/RELEASING.md has the commands. A release
# build never draws them.
#
# Needs rsvg-convert and icotool (apt install librsvg2-bin icoutils).
#
# Every size is drawn from the vector, so none is a resized bitmap. The 256 frame is stored as
# PNG and the rest as BMP, which is what Windows expects.
set -euo pipefail

logo=$(dirname "$0")/../../src/editor/images/logo.svg
work=$(mktemp -d)

# The logo's page is not square and cuts off the top of the pencil. This box holds the whole
# drawing, centered, with a small margin.
sed -E 's/^<svg width="[0-9.]+" height="[0-9.]+"/<svg viewBox="-0.5 -1.35 53 53" width="53" height="53"/' "$logo" > "$work/icon.svg"
grep -q 'viewBox=' "$work/icon.svg" || { echo "make-icons: the logo's <svg> tag has changed shape" >&2; exit 1; }

frames=()
for size in 16 20 24 32 40 48 64 96 128; do
  rsvg-convert -w "$size" -h "$size" "$work/icon.svg" -o "$work/$size.png"
  frames+=("$work/$size.png")
done
rsvg-convert -w 256 -h 256 "$work/icon.svg" -o "$work/svgedit.png"
icotool --create --output="$work/svgedit.ico" "${frames[@]}" --raw="$work/svgedit.png"

icotool --list "$work/svgedit.ico"
echo "$work"
