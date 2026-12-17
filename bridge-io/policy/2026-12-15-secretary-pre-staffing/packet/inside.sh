#!/bin/sh
set -u
umask 077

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

# Step 1: Create and chmod 0700 /run/user-private and work directories BEFORE any D-Bus or keyring startup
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

# Verify /run/user-private mode is 0700
run_private_mode=$(stat -c %a /run/user-private 2>/dev/null || printf '0')
if [ "$run_private_mode" != "700" ]; then
  echo "inside.sh: /run/user-private mode is not 0700" >&2
  exit 2
fi

# Step 2: Start dbus-daemon, export DBUS_SESSION_BUS_ADDRESS, retain DBUS_PID for cleanup trap
dbus_stderr="$out_dir/dbus-daemon.stderr"
DBUS_SESSION_BUS_ADDRESS=$(/usr/bin/dbus-daemon --session --fork --nopidfile --print-address=1 --print-pid=3 --address=unix:dir=/run/user-private 3>/run/user-private/dbus.pid 2>"$dbus_stderr")
dbus_start_status=$?

# Validate DBUS_SESSION_BUS_ADDRESS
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

# Read DBUS_PID from /run/user-private/dbus.pid (written by --print-pid=3)
DBUS_PID=""
if [ -r /run/user-private/dbus.pid ]; then
  DBUS_PID=$(cat /run/user-private/dbus.pid 2>/dev/null | tr -cd '0-9' || true)
fi
if [ -z "$DBUS_PID" ]; then
  echo "inside.sh: DBUS_PID not available from /run/user-private/dbus.pid" >&2
  exit 2
fi

# Register cleanup trap immediately upon starting dbus-daemon
cleanup_dbus() {
  if [ -n "$DBUS_PID" ]; then
    kill "$DBUS_PID" 2>/dev/null || true
    wait "$DBUS_PID" 2>/dev/null || true
  fi
}
trap cleanup_dbus EXIT INT TERM

# Step 3: Start gnome-keyring-daemon --foreground --unlock --components=secrets fed via private pipe
keyring_log="$out_dir/gnome-keyring.log"
unlock_value=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')

# Feed the disposable unlock value through a private pipe. The value is never
# written to a file, command-line argument, or log. The trailing sleep keeps
# the daemon stdin pipe open after the unlock line has been consumed.
(printf '%s\n' "$unlock_value"; exec sleep 600) | \
  /usr/bin/gnome-keyring-daemon --foreground --unlock --components=secrets \
  >"$keyring_log" 2>&1 &
keyring_job_pid=$!
unset unlock_value

KEYRING_PID=""
keyring_cleanup_pid=""

# Update cleanup trap to include keyring cleanup
cleanup_all() {
  if [ -n "$keyring_cleanup_pid" ]; then
    kill "$keyring_cleanup_pid" 2>/dev/null || true
  fi
  kill "$keyring_job_pid" 2>/dev/null || true
  wait "$keyring_job_pid" 2>/dev/null || true
  if [ -n "$DBUS_PID" ]; then
    kill "$DBUS_PID" 2>/dev/null || true
    wait "$DBUS_PID" 2>/dev/null || true
  fi
}
trap cleanup_all EXIT INT TERM

attempt=0
while [ "$attempt" -lt 50 ]; do
  if command -v pgrep >/dev/null 2>&1; then
    KEYRING_PID=$(pgrep -f '^/usr/bin/gnome-keyring-daemon' 2>/dev/null | head -n 1 || true)
  fi
  if [ -n "$KEYRING_PID" ]; then
    break
  fi
  attempt=$((attempt + 1))
  sleep 0.1 2>/dev/null || sleep 1
done
keyring_cleanup_pid=$KEYRING_PID
export KEYRING_PID

# Update trap with KEYRING_PID
trap cleanup_all EXIT INT TERM

# Step 4: Give the private bus a moment to publish the Secret Service names
# before the read-only preflight probes them. Failure is still reported honestly
# by preflight.sh as exit 2.
sleep 1

/bin/sh /packet/preflight.sh "$out_dir/preflight.json"
preflight_status=$?
if [ "$preflight_status" -ne 0 ]; then
  exit 2
fi

if [ "$mode" = "preflight" ]; then
  exit 0
fi

/usr/bin/node /packet/collector.mjs \
  --locale "$locale" \
  --manifest "$manifest_path" \
  --out "$out_dir" \
  --preflight "$out_dir/preflight.json"
collector_status=$?
exit "$collector_status"