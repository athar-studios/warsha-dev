#!/bin/sh
set -eu

fresh_dir=${1:?usage: prepare-rootfs.sh <fresh-private-dir>}
if [ -L "$fresh_dir" ]; then
  echo "fresh dir must not be a symlink" >&2
  exit 2
fi

mkdir -p \
  "$fresh_dir/home" \
  "$fresh_dir/config/warsha" \
  "$fresh_dir/data/warsha" \
  "$fresh_dir/evidence" \
  "$fresh_dir/preflight"

chmod 0700 \
  "$fresh_dir" \
  "$fresh_dir/home" \
  "$fresh_dir/config" \
  "$fresh_dir/config/warsha" \
  "$fresh_dir/data" \
  "$fresh_dir/data/warsha" \
  "$fresh_dir/evidence" \
  "$fresh_dir/preflight"
