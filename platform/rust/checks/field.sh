#!/bin/bash
# Run against a built, generated app with the installed SDK. Read-only checkout.
set -euo pipefail
if [ "$#" -lt 2 ] || [ "$#" -gt 4 ]; then
  echo "Usage: bash field.sh <generated Field Notes directory> <binary or census directory> [field|differential|workload|census|manifests|clock|delivery|publish|client|access <companion directory>]" >&2
  exit 2
fi
home=$(cd -- "$(dirname -- "$0")" && pwd -P)
consumer=$(cd -- "$1" && pwd -P)
binary=$2
opt=()
case ${3:-field} in
  field) target=field-notes-host; driver=field.mjs ;;
  differential) target=differential; driver=differential.mjs ;;
  workload) target=workload-check; driver=workload.mjs ;;
  census)
    [ "$#" -eq 3 ] || exit 2
    target=geometry.json
    driver=census.mjs
    folder=$(cd -- "$binary" && pwd -P)
    for file in homes.le32 result.json multi_cell.ndjson single_home.ndjson; do
      test -f "$folder/$file" && test ! -L "$folder/$file"
      opt+=(--ro-bind "$folder/$file" "/population/$file")
    done
    binary="$home/../geometry/tests/fixtures/geometry-crosscheck.json"
    ;;
  manifests) target=inspect-manifest; driver=manifests.mjs ;;
  clock) target=inspect-manifest; driver=clock.mjs ;;
  delivery) target=delivery-check; driver=delivery.mjs ;;
  publish) target=field-notes-host; driver=publish.mjs ;;
  client) target=field-notes-host; driver=client.mjs ;;
  access)
    [ "$#" -eq 4 ] || exit 2
    target=field-notes-host
    driver=access.mjs
    companion=$(cd -- "$4" && pwd -P)
    test -s "$companion/index.mjs"
    opt+=(--ro-bind "$companion" /consumer/companion)
    ;;
  *) exit 2 ;;
esac
node=$(realpath -- "$(command -v node)")
test -x "$node" && test -f "$binary"
if [ "$target" = geometry.json ]; then test -s "$binary"; else test -x "$binary"; fi
test -s "$consumer/dist/contract.js" && test -s "$consumer/agent-demo.mjs"
exec bwrap --unshare-all --new-session --die-with-parent --clearenv --cap-drop ALL \
    --ro-bind /usr /usr --symlink usr/lib /lib --symlink usr/lib64 /lib64 --symlink usr/bin /bin \
    --dev /dev --proc /proc --tmpfs /tmp --tmpfs /home --dir /etc \
    --ro-bind /etc/ld.so.cache /etc/ld.so.cache \
    --ro-bind "$node" /node --ro-bind "$binary" "/$target" \
    --ro-bind "$consumer/node_modules" /consumer/node_modules \
    --ro-bind "$consumer/dist" /consumer/dist "${opt[@]}" \
    --ro-bind "$home/$driver" /consumer/agent-demo.mjs \
    --setenv PATH /:/usr/bin:/bin --setenv HOME /home --setenv TMPDIR /tmp \
    --setenv LC_ALL C.UTF-8 --setenv CI 1 --setenv NO_COLOR 1 --setenv DO_NOT_TRACK 1 \
    --chdir /consumer /node agent-demo.mjs
