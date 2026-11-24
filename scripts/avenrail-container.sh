#!/bin/sh
set -eu

if [ "$#" -eq 0 ]; then
    printf 'Usage: %s [docker run options] IMAGE [CLI arguments]\n' "$0" >&2
    exit 2
fi

project_root=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)
exec docker run --rm --user 1000:1000 --cap-drop=ALL \
    --security-opt no-new-privileges \
    --security-opt "seccomp=$project_root/runtime/docker-seccomp.json" \
    "$@"
