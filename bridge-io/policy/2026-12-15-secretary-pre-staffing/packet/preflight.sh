#!/bin/sh
set -u

out_path=${1:?usage: preflight.sh <output-json>}

json_escape() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'
}

bool_word() {
  if [ "$1" = "true" ]; then
    printf 'true'
  else
    printf 'false'
  fi
}

mkdir -p "$(dirname "$out_path")"

bwrap_ok=false
dbus_ok=false
keyring_ok=false
node_ok=false
git_ok=false
[ -x /usr/bin/bwrap ] && bwrap_ok=true
[ -x /usr/bin/dbus-run-session ] && dbus_ok=true
[ -x /usr/bin/gnome-keyring-daemon ] && keyring_ok=true
[ -x /usr/bin/node ] && node_ok=true
[ -x /usr/bin/git ] && git_ok=true

node_version=""
git_version=""
if [ "$node_ok" = "true" ]; then
  node_version=$(/usr/bin/node --version 2>/dev/null | head -n 1)
fi
if [ "$git_ok" = "true" ]; then
  git_version=$(/usr/bin/git --version 2>/dev/null | head -n 1)
fi

sys_bind=false
host_home_mount=false
run_tmpfs=false
host_run_bind=false
mountinfo_path=/proc/self/mountinfo
if [ -r "$mountinfo_path" ]; then
  while IFS= read -r mount_line; do
    mount_point=$(printf '%s' "$mount_line" | awk '{print $5}')
    case "$mount_point" in
      /sys)
        case "$mount_line" in
          *" - sysfs "*|*" - tmpfs "*) sys_bind=true ;;
        esac
        ;;
      /home|/home/*)
        host_home_mount=true
        ;;
      /run)
        case "$mount_line" in
          *" - tmpfs "*) run_tmpfs=true ;;
          *) host_run_bind=true ;;
        esac
        ;;
    esac
  done < "$mountinfo_path"
fi

runtime_dir=${XDG_RUNTIME_DIR:-}
run_private=false
if [ "$runtime_dir" = "/run/user-private" ] && [ "$run_tmpfs" = "true" ] && [ "$host_run_bind" = "false" ] && [ -d "$runtime_dir" ]; then
  run_private=true
fi

ns_mnt=0
ns_net=0
ns_pid=0
ns_user=0
ns_ipc=0
ns_uts=0
for ns_name in mnt net pid user ipc uts; do
  ns_path="/proc/self/ns/$ns_name"
  if [ -e "$ns_path" ]; then
    ns_inode=$(stat -c %i "$ns_path" 2>/dev/null || printf '0')
    case "$ns_name" in
      mnt) ns_mnt=$ns_inode ;;
      net) ns_net=$ns_inode ;;
      pid) ns_pid=$ns_inode ;;
      user) ns_user=$ns_inode ;;
      ipc) ns_ipc=$ns_inode ;;
      uts) ns_uts=$ns_inode ;;
    esac
  fi
done

lo_up=false
lo_addr=""
non_loopback_routes=0
if command -v ip >/dev/null 2>&1; then
  link_json=$(ip -j link show lo 2>/dev/null || true)
  case "$link_json" in
    *'"operstate": "UP"'*|*'"operstate":"UP"'*) lo_up=true ;;
  esac
  addr_json=$(ip -j addr show lo 2>/dev/null || true)
  case "$addr_json" in
    *'"local": "127.0.0.1"'*'"/8"'*) lo_addr="127.0.0.1/8" ;;
    *'127.0.0.1/8'*) lo_addr="127.0.0.1/8" ;;
  esac
  route_text=$(ip route show 2>/dev/null || true)
  non_loopback_routes=$(printf '%s\n' "$route_text" | awk 'NF && $1 !~ /^127\./ {count++} END {print count+0}')
fi

secrets_bus_listed=false
keyring_bus_listed=false
keyring_owner_pid_matches=false
read_alias_ok=false
secret_tool_roundtrip_ok=false
keyring_pid=${KEYRING_PID:-}

if command -v gdbus >/dev/null 2>&1; then
  bus_names=$(gdbus call --session \
    --dest org.freedesktop.DBus \
    --object-path /org/freedesktop/DBus \
    --method org.freedesktop.DBus.ListNames 2>/dev/null || true)
  case "$bus_names" in
    *'org.freedesktop.secrets'*) secrets_bus_listed=true ;;
  esac
  case "$bus_names" in
    *'org.gnome.keyring'*) keyring_bus_listed=true ;;
  esac

  if [ "$secrets_bus_listed" = "true" ]; then
    if gdbus call --session \
      --dest org.freedesktop.secrets \
      --object-path /org/freedesktop/secrets \
      --method org.freedesktop.Secret.Service.ReadAlias default \
      >/dev/null 2>&1; then
      read_alias_ok=true
    fi

    owner_pid=$(gdbus call --session \
      --dest org.freedesktop.DBus \
      --object-path /org/freedesktop/DBus \
      --method org.freedesktop.DBus.GetConnectionUnixProcessID org.freedesktop.secrets 2>/dev/null \
      | awk '{print $2}' | tr -cd '0-9')
    if [ -n "$keyring_pid" ] && [ -n "$owner_pid" ] && [ "$owner_pid" = "$keyring_pid" ]; then
      keyring_owner_pid_matches=true
    fi
  fi
fi

if command -v secret-tool >/dev/null 2>&1; then
  probe_value=$(head -c 18 /dev/urandom | od -An -tx1 | tr -d ' \n')
  if printf '%s' "$probe_value" | secret-tool store \
      --label="Warsha preflight disposable" warsha-preflight disposable \
      >/dev/null 2>&1; then
    looked_up=$(secret-tool lookup warsha-preflight disposable 2>/dev/null || true)
    secret-tool clear warsha-preflight disposable >/dev/null 2>&1 || true
    if [ "$looked_up" = "$probe_value" ]; then
      secret_tool_roundtrip_ok=true
    fi
  fi
  unset probe_value looked_up
fi

preflight_exit=0
if [ "$bwrap_ok" != "true" ] \
  || [ "$dbus_ok" != "true" ] \
  || [ "$keyring_ok" != "true" ] \
  || [ "$node_ok" != "true" ] \
  || [ "$git_ok" != "true" ] \
  || [ "$lo_up" != "true" ] \
  || [ "$lo_addr" != "127.0.0.1/8" ] \
  || [ "$non_loopback_routes" != "0" ] \
  || [ "$sys_bind" = "true" ] \
  || [ "$host_home_mount" = "true" ] \
  || [ "$run_private" != "true" ] \
  || { [ "$secrets_bus_listed" != "true" ] && [ "$keyring_bus_listed" != "true" ]; } \
  || { [ "$read_alias_ok" != "true" ] && [ "$secret_tool_roundtrip_ok" != "true" ]; }; then
  preflight_exit=2
fi

tmp_path="$out_path.tmp"
{
  printf '{\n'
  printf '  "exit": %s,\n' "$preflight_exit"
  printf '  "node_version": "%s",\n' "$(json_escape "$node_version")"
  printf '  "git_version": "%s",\n' "$(json_escape "$git_version")"
  printf '  "lo_up": %s,\n' "$(bool_word "$lo_up")"
  printf '  "lo_addr": "%s",\n' "$(json_escape "$lo_addr")"
  printf '  "non_loopback_routes": %s,\n' "$non_loopback_routes"
  printf '  "sys_bind": %s,\n' "$(bool_word "$sys_bind")"
  printf '  "host_home_mount": %s,\n' "$(bool_word "$host_home_mount")"
  printf '  "run_private": %s,\n' "$(bool_word "$run_private")"
  printf '  "secrets": {\n'
  printf '    "secrets_bus_listed": %s,\n' "$(bool_word "$secrets_bus_listed")"
  printf '    "keyring_bus_listed": %s,\n' "$(bool_word "$keyring_bus_listed")"
  printf '    "keyring_owner_pid_matches": %s,\n' "$(bool_word "$keyring_owner_pid_matches")"
  printf '    "read_alias_ok": %s,\n' "$(bool_word "$read_alias_ok")"
  printf '    "secret_tool_roundtrip_ok": %s\n' "$(bool_word "$secret_tool_roundtrip_ok")"
  printf '  },\n'
  printf '  "tools": {\n'
  printf '    "bwrap": %s,\n' "$(bool_word "$bwrap_ok")"
  printf '    "dbus_run_session": %s,\n' "$(bool_word "$dbus_ok")"
  printf '    "gnome_keyring_daemon": %s,\n' "$(bool_word "$keyring_ok")"
  printf '    "node": %s,\n' "$(bool_word "$node_ok")"
  printf '    "git": %s\n' "$(bool_word "$git_ok")"
  printf '  },\n'
  printf '  "namespaces": {\n'
  printf '    "mnt": %s,\n' "$ns_mnt"
  printf '    "net": %s,\n' "$ns_net"
  printf '    "pid": %s,\n' "$ns_pid"
  printf '    "user": %s,\n' "$ns_user"
  printf '    "ipc": %s,\n' "$ns_ipc"
  printf '    "uts": %s\n' "$ns_uts"
  printf '  }\n'
  printf '}\n'
} > "$tmp_path"
mv "$tmp_path" "$out_path"

exit "$preflight_exit"
