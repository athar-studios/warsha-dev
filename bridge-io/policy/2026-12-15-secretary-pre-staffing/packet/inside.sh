#!/bin/sh
set -u
umask 077

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

mode=full
locale=""
manifest_path=""
out_dir=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --preflight-only)
      mode=preflight
      shift
      ;;
    --locale)
      [ "$#" -ge 2 ] || { echo "missing --locale value" >&2; exit 2; }
      locale=$2
      shift 2
      ;;
    --manifest)
      [ "$#" -ge 2 ] || { echo "missing --manifest value" >&2; exit 2; }
      manifest_path=$2
      shift 2
      ;;
    --out)
      [ "$#" -ge 2 ] || { echo "missing --out value" >&2; exit 2; }
      out_dir=$2
      shift 2
      ;;
    *)
      echo "unknown inside.sh argument: $1" >&2
      exit 2
      ;;
  esac
done

if [ -z "$out_dir" ]; then
  echo "inside.sh requires --out" >&2
  exit 2
fi

if [ "$mode" = "full" ]; then
  case "$locale" in
    en|ar) ;;
    *)
      echo "inside.sh full mode requires --locale en|ar" >&2
      exit 2
      ;;
  esac
  if [ -z "$manifest_path" ] || [ ! -f "$manifest_path" ]; then
    echo "inside.sh full mode requires an existing --manifest file" >&2
    exit 2
  fi
fi

# Step 1: Verify private XDG_RUNTIME_DIR, create and chmod 0700 /run/user-private
# and work directories BEFORE any D-Bus or keyring startup.
if [ -n "${XDG_RUNTIME_DIR:-}" ] && [ "$XDG_RUNTIME_DIR" != "/run/user-private" ]; then
  echo "inside.sh: XDG_RUNTIME_DIR must be /run/user-private" >&2
  exit 2
fi
XDG_RUNTIME_DIR=/run/user-private
export XDG_RUNTIME_DIR

mkdir -p \
  /run/user-private \
  /work/home \
  /work/config/warsha \
  /work/data/warsha \
  "$out_dir"
chmod 0700 \
  /run/user-private \
  /work/home \
  /work/config \
  /work/config/warsha \
  /work/data \
  /work/data/warsha \
  "$out_dir"

# Verify /run/user-private exists as directory, owned by current uid, mode 0700
run_private_mode=$(stat -c %a /run/user-private 2>/dev/null || printf '0')
run_private_uid=$(stat -c %u /run/user-private 2>/dev/null || printf '-1')
if [ ! -d /run/user-private ] || [ "$run_private_mode" != "700" ] || [ "$run_private_uid" != "$(id -u)" ]; then
  echo "inside.sh: /run/user-private must be an owned 0700 directory" >&2
  exit 2
fi

if [ ! -r "$script_dir/private-cleanup.sh" ]; then
  echo "inside.sh: missing private-cleanup.sh" >&2
  exit 2
fi
. "$script_dir/private-cleanup.sh"

on_exit_cleanup() {
  private_cleanup_all || true
}
on_signal_int() {
  private_cleanup_all || true
  trap - EXIT INT TERM
  exit 130
}
on_signal_term() {
  private_cleanup_all || true
  trap - EXIT INT TERM
  exit 143
}
trap on_exit_cleanup EXIT
trap on_signal_int INT
trap on_signal_term TERM

# Step 2: Start dbus-daemon, export DBUS_SESSION_BUS_ADDRESS, retain DBUS_PID for bounded cleanup
dbus_stderr="$out_dir/dbus-daemon.stderr"
DBUS_SESSION_BUS_ADDRESS=$(/usr/bin/dbus-daemon --session --fork --nopidfile --print-address=1 --print-pid=3 --address=unix:dir=/run/user-private 3>/run/user-private/dbus.pid 2>"$dbus_stderr")
dbus_start_status=$?

DBUS_PID=""
if [ -r /run/user-private/dbus.pid ]; then
  DBUS_PID=$(cat /run/user-private/dbus.pid 2>/dev/null | tr -cd '0-9' || true)
  private_register_dbus_pid "$DBUS_PID"
fi

if [ "$dbus_start_status" -ne 0 ] || [ -z "$DBUS_SESSION_BUS_ADDRESS" ]; then
  cat "$dbus_stderr" >&2
  echo "inside.sh: dbus-daemon failed to start or produced empty address" >&2
  exit 2
fi

case "$DBUS_SESSION_BUS_ADDRESS" in
  unix:path=/run/user-private/*) ;;
  *)
    cat "$dbus_stderr" >&2
    echo "inside.sh: DBUS_SESSION_BUS_ADDRESS does not begin with unix:path=/run/user-private/" >&2
    exit 2
    ;;
esac

export DBUS_SESSION_BUS_ADDRESS

if [ -z "$DBUS_PID" ]; then
  echo "inside.sh: DBUS_PID not available from /run/user-private/dbus.pid" >&2
  exit 2
fi

# Step 3: Start gnome-keyring-daemon --foreground --unlock --components=secrets
# via private FIFO feeder tracked with explicit consumer & feeder PIDs (no sleep 600, no pgrep).
keyring_log="$out_dir/gnome-keyring.log"
unlock_value=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')

if ! private_start_keyring_feeder \
    /run/user-private \
    "$keyring_log" \
    unlock_value \
    /usr/bin/gnome-keyring-daemon --foreground --unlock --components=secrets; then
  unset unlock_value
  echo "inside.sh: failed to launch gnome-keyring-daemon" >&2
  exit 2
fi
unset unlock_value

KEYRING_PID=$PRIVATE_CONSUMER_PID
export KEYRING_PID

# Step 4: Give the private bus a brief bounded window to publish Secret Service
# names while the tracked keyring consumer remains alive; exit wait early if consumer exits.
wait_step=0
while [ "$wait_step" -lt 10 ]; do
  if ! private_is_pid_alive "$KEYRING_PID"; then
    break
  fi
  private_sleep_tenth
  wait_step=$((wait_step + 1))
done

/bin/sh "$script_dir/preflight.sh" "$out_dir/preflight.json"
preflight_status=$?
if [ "$preflight_status" -ne 0 ]; then
  exit 2
fi

if [ "$mode" = "preflight" ]; then
  exit 0
fi

/usr/bin/node "$script_dir/collector.mjs" \
  --locale "$locale" \
  --manifest "$manifest_path" \
  --out "$out_dir" \
  --preflight "$out_dir/preflight.json"
collector_status=$?
exit "$collector_status"
