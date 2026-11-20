#!/bin/sh
set -eu
# Playwright uses fd 3/4 for its DevTools pipe. Docker attaches only stdin/stdout.
for argument do
    shift
    case "$argument" in
        --user-data-dir=*) set -- "$@" --user-data-dir=/tmp/profile ;;
        *) set -- "$@" "$argument" ;;
    esac
done
exec docker run --pull never --rm --init -i --name "$AVENRAIL_OFFLINE_NAME" \
    --label "avenrail.offline=$AVENRAIL_OFFLINE_NAME" --network none --read-only \
    --cap-drop ALL --cap-add SYS_CHROOT --env HOME=/tmp --security-opt no-new-privileges --security-opt "seccomp=$AVENRAIL_OFFLINE_SECCOMP" \
    --user 1000:1000 --pids-limit 256 --memory 1g --shm-size 128m \
    --tmpfs /tmp:rw,nosuid,nodev --tmpfs /home/node:rw,nosuid,nodev \
    --mount "$AVENRAIL_OFFLINE_MOUNT" --entrypoint timeout "$AVENRAIL_OFFLINE_IMAGE" \
    -k 2 "$AVENRAIL_OFFLINE_SECONDS" sh -c 'exec /usr/bin/chromium "$@" 3<&0 4>&1 </dev/null >&2' chromium "$@" <&3 >&4
