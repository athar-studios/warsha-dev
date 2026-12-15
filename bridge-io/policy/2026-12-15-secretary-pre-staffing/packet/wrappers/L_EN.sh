#!/bin/sh
set -eu

: "${FRESH_DIR:?set FRESH_DIR to the fresh EN evidence directory}"
: "${WARSHAD_BIN:?set WARSHAD_BIN to the provenance-verified warshad binary}"
: "${BINARY_MANIFEST:?set BINARY_MANIFEST to the provenance-verified binary manifest}"
: "${PACKET_DIR:?set PACKET_DIR to the reviewed packet directory}"

exec timeout --signal=TERM --kill-after=10s 240s /usr/bin/bwrap \
  --unshare-all \
  --die-with-parent \
  --new-session \
  --ro-bind /usr /usr \
  --symlink usr/bin /bin \
  --symlink usr/sbin /sbin \
  --symlink usr/lib /lib \
  --symlink usr/lib64 /lib64 \
  --ro-bind /etc /etc \
  --dev /dev \
  --proc /proc \
  --tmpfs /tmp \
  --tmpfs /run \
  --dir /work \
  --bind "$FRESH_DIR" /work \
  --dir /opt/warshad \
  --ro-bind "$WARSHAD_BIN" /opt/warshad/warshad \
  --ro-bind "$BINARY_MANIFEST" /opt/warshad/binary-manifest.json \
  --dir /packet \
  --ro-bind "$PACKET_DIR" /packet \
  --chdir /work \
  /usr/bin/env -i \
  HOME=/work/home \
  XDG_CONFIG_HOME=/work/config \
  XDG_DATA_HOME=/work/data \
  XDG_RUNTIME_DIR=/run/user-private \
  WARSHA_DATA_DIR=/work/data/warsha \
  WARSHA_REMOTE_BIND=localhost \
  PATH=/usr/bin:/bin \
  LANG=C.UTF-8 \
  /usr/bin/dbus-run-session -- \
  /bin/sh /packet/inside.sh --locale en --manifest /opt/warshad/binary-manifest.json --out /work/evidence
