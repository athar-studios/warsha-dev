#!/bin/sh
set -u

out_path=${1:?usage: preflight.sh <output-json>}
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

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
dbus_daemon_ok=false
keyring_ok=false
node_ok=false
git_ok=false
[ -x /usr/bin/bwrap ] && bwrap_ok=true
[ -x /usr/bin/dbus-daemon ] && dbus_daemon_ok=true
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
run_private_mode=""
if [ "$runtime_dir" = "/run/user-private" ] && [ "$run_tmpfs" = "true" ] && [ "$host_run_bind" = "false" ] && [ -d "$runtime_dir" ]; then
  run_private=true
  run_private_mode=$(stat -c %a "$runtime_dir" 2>/dev/null || printf '0')
fi

# DBUS_SESSION_BUS_ADDRESS prefix check
dbus_addr_ok=false
if [ -n "${DBUS_SESSION_BUS_ADDRESS:-}" ]; then
  case "$DBUS_SESSION_BUS_ADDRESS" in
    unix:path=/run/user-private/*) dbus_addr_ok=true ;;
  esac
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
ip_available=false
ip_executed=false
ip_cmd_exit=0
ip_addr_json=""
ip_addr_valid=false
ip_addr_error=""
if command -v ip >/dev/null 2>&1; then
  ip_available=true
  link_json=$(ip -j link show lo 2>/dev/null || true)
  # Accept lo_up only when ifname=='lo', flags array contains 'UP', and operstate is 'UP' or 'UNKNOWN'
  case "$link_json" in
    *'"ifname": "lo"'*|*'"ifname":"lo"'*)
      case "$link_json" in
        *'"UP"'*)
          case "$link_json" in
            *'"operstate": "UP"'*|*'"operstate":"UP"'*|*'"operstate": "UNKNOWN"'*|*'"operstate":"UNKNOWN"'*) lo_up=true ;;
          esac
          ;;
      esac
      ;;
  esac

  ip_executed=true
  ip_addr_json=$(ip -j addr show 2>/dev/null)
  ip_cmd_exit=$?
  if [ "$ip_cmd_exit" -eq 0 ] && [ "$node_ok" = "true" ] && [ -r "$script_dir/addr-info.mjs" ]; then
    addr_check_out=$(printf '%s' "$ip_addr_json" | /usr/bin/node "$script_dir/addr-info.mjs" --stdin 2>/dev/null)
    addr_check_exit=$?
    if [ "$addr_check_exit" -eq 0 ]; then
      ip_addr_valid=true
      lo_addr="127.0.0.1/8"
    else
      ip_addr_valid=false
      lo_addr=""
      ip_addr_error=$(printf '%s' "$addr_check_out" | /usr/bin/node -e 'const fs=require("node:fs"); try{const d=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(String(d.error_code||"AddrInfoValidationFailed"));}catch{process.stdout.write("AddrInfoValidationFailed");}' 2>/dev/null || printf 'AddrInfoValidationFailed')
    fi
  elif [ "$ip_cmd_exit" -ne 0 ]; then
    ip_addr_error="IpCommandFailed"
  fi

  route_text=$(ip route show 2>/dev/null || true)
  non_loopback_routes=$(printf '%s\n' "$route_text" | awk 'NF && $1 !~ /^127\./ {count++} END {print count+0}')
fi

secrets_bus_listed=false
keyring_bus_listed=false
keyring_owner_pid_matches=false
read_alias_ok=false
secret_tool_roundtrip_ok=false

diag_tmp="$out_path.diag.tmp"
rm -f "$diag_tmp" 2>/dev/null || true

if [ "$node_ok" = "true" ] && [ -r "$script_dir/probe-diagnostics.mjs" ]; then
  if printf '%s' "$ip_addr_json" | /usr/bin/node "$script_dir/probe-diagnostics.mjs" \
      --ip-available "$ip_available" \
      --ip-executed "$ip_executed" \
      --ip-exit "$ip_cmd_exit" \
      --ip-valid "$ip_addr_valid" \
      --ip-error-code "${ip_addr_error:-null}" \
      --ip-json-stdin >"$diag_tmp" 2>/dev/null; then
    eval_summary=$(/usr/bin/node -e '
      const fs = require("node:fs");
      const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const s = d.secrets || {};
      const lines = [
        "lo_addr=" + (d.lo_addr === "127.0.0.1/8" ? "127.0.0.1/8" : ""),
        "secrets_bus_listed=" + (s.secrets_bus_listed === true ? "true" : "false"),
        "keyring_bus_listed=" + (s.keyring_bus_listed === true ? "true" : "false"),
        "keyring_owner_pid_matches=" + (s.keyring_owner_pid_matches === true ? "true" : "false"),
        "read_alias_ok=" + (s.read_alias_ok === true ? "true" : "false"),
        "secret_tool_roundtrip_ok=" + (s.secret_tool_roundtrip_ok === true ? "true" : "false")
      ];
      process.stdout.write(lines.join("\n") + "\n");
    ' "$diag_tmp" 2>/dev/null || true)
    for kv in $eval_summary; do
      case "$kv" in
        lo_addr=*) lo_addr=${kv#lo_addr=} ;;
        secrets_bus_listed=*) secrets_bus_listed=${kv#secrets_bus_listed=} ;;
        keyring_bus_listed=*) keyring_bus_listed=${kv#keyring_bus_listed=} ;;
        keyring_owner_pid_matches=*) keyring_owner_pid_matches=${kv#keyring_owner_pid_matches=} ;;
        read_alias_ok=*) read_alias_ok=${kv#read_alias_ok=} ;;
        secret_tool_roundtrip_ok=*) secret_tool_roundtrip_ok=${kv#secret_tool_roundtrip_ok=} ;;
      esac
    done
  fi
fi

preflight_exit=0
if [ "$bwrap_ok" != "true" ] \
  || [ "$dbus_daemon_ok" != "true" ] \
  || [ "$keyring_ok" != "true" ] \
  || [ "$node_ok" != "true" ] \
  || [ "$git_ok" != "true" ] \
  || [ "$lo_up" != "true" ] \
  || [ "$lo_addr" != "127.0.0.1/8" ] \
  || [ "$non_loopback_routes" != "0" ] \
  || [ "$sys_bind" = "true" ] \
  || [ "$host_home_mount" = "true" ] \
  || [ "$run_private" != "true" ] \
  || [ "$run_private_mode" != "700" ] \
  || [ "$dbus_addr_ok" != "true" ] \
  || { [ "$secrets_bus_listed" != "true" ] && [ "$keyring_bus_listed" != "true" ]; } \
  || { [ "$read_alias_ok" != "true" ] && [ "$secret_tool_roundtrip_ok" != "true" ]; }; then
  preflight_exit=2
fi

tmp_path="$out_path.tmp"
if [ "$node_ok" = "true" ] && [ -r "$diag_tmp" ]; then
  /usr/bin/node -e '
    const fs = require("node:fs");
    const diag = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const out = {
      exit: Number(process.argv[2]),
      node_version: process.argv[3],
      git_version: process.argv[4],
      lo_up: process.argv[5] === "true",
      lo_addr: diag.lo_addr || "",
      addr_info_scope: "all-interfaces",
      non_loopback_routes: Number(process.argv[6]),
      sys_bind: process.argv[7] === "true",
      host_home_mount: process.argv[8] === "true",
      run_private: process.argv[9] === "true",
      run_private_mode: process.argv[10],
      dbus_addr_ok: process.argv[11] === "true",
      secrets: diag.secrets,
      diagnostics: diag.diagnostics,
      tools: {
        bwrap: process.argv[12] === "true",
        dbus_daemon: process.argv[13] === "true",
        gnome_keyring_daemon: process.argv[14] === "true",
        node: process.argv[15] === "true",
        git: process.argv[16] === "true"
      },
      namespaces: {
        mnt: Number(process.argv[17]),
        net: Number(process.argv[18]),
        pid: Number(process.argv[19]),
        user: Number(process.argv[20]),
        ipc: Number(process.argv[21]),
        uts: Number(process.argv[22])
      }
    };
    fs.writeFileSync(process.argv[23], JSON.stringify(out, null, 2) + "\n", { mode: 0o600 });
  ' \
    "$diag_tmp" \
    "$preflight_exit" \
    "$node_version" \
    "$git_version" \
    "$lo_up" \
    "$non_loopback_routes" \
    "$sys_bind" \
    "$host_home_mount" \
    "$run_private" \
    "$run_private_mode" \
    "$dbus_addr_ok" \
    "$bwrap_ok" \
    "$dbus_daemon_ok" \
    "$keyring_ok" \
    "$node_ok" \
    "$git_ok" \
    "$ns_mnt" \
    "$ns_net" \
    "$ns_pid" \
    "$ns_user" \
    "$ns_ipc" \
    "$ns_uts" \
    "$tmp_path"
  rm -f "$diag_tmp" 2>/dev/null || true
else
  rm -f "$diag_tmp" 2>/dev/null || true
  {
    printf '{\n'
    printf '  "exit": %s,\n' "$preflight_exit"
    printf '  "node_version": "%s",\n' "$(json_escape "$node_version")"
    printf '  "git_version": "%s",\n' "$(json_escape "$git_version")"
    printf '  "lo_up": %s,\n' "$(bool_word "$lo_up")"
    printf '  "lo_addr": "%s",\n' "$(json_escape "$lo_addr")"
    printf '  "addr_info_scope": "all-interfaces",\n'
    printf '  "non_loopback_routes": %s,\n' "$non_loopback_routes"
    printf '  "sys_bind": %s,\n' "$(bool_word "$sys_bind")"
    printf '  "host_home_mount": %s,\n' "$(bool_word "$host_home_mount")"
    printf '  "run_private": %s,\n' "$(bool_word "$run_private")"
    printf '  "run_private_mode": "%s",\n' "$(json_escape "$run_private_mode")"
    printf '  "dbus_addr_ok": %s,\n' "$(bool_word "$dbus_addr_ok")"
    printf '  "secrets": {\n'
    printf '    "secrets_bus_listed": %s,\n' "$(bool_word "$secrets_bus_listed")"
    printf '    "keyring_bus_listed": %s,\n' "$(bool_word "$keyring_bus_listed")"
    printf '    "keyring_owner_pid_matches": %s,\n' "$(bool_word "$keyring_owner_pid_matches")"
    printf '    "read_alias_ok": %s,\n' "$(bool_word "$read_alias_ok")"
    printf '    "secret_tool_roundtrip_ok": %s\n' "$(bool_word "$secret_tool_roundtrip_ok")"
    printf '  },\n'
    printf '  "diagnostics": {\n'
    printf '    "stages": {\n'
    printf '      "ip_addr": {"executable_available": false, "executed": false, "exit_code": null, "duration_ms": null, "status": "skipped", "skipped_reason": "node_missing", "error_class": null},\n'
    printf '      "list_names": {"executable_available": false, "executed": false, "exit_code": null, "duration_ms": null, "status": "skipped", "skipped_reason": "node_missing", "error_class": null},\n'
    printf '      "gdbus_owner": {"executable_available": false, "executed": false, "exit_code": null, "duration_ms": null, "status": "skipped", "skipped_reason": "node_missing", "error_class": null},\n'
    printf '      "read_alias": {"executable_available": false, "executed": false, "exit_code": null, "duration_ms": null, "status": "skipped", "skipped_reason": "node_missing", "error_class": null},\n'
    printf '      "store": {"executable_available": false, "executed": false, "exit_code": null, "duration_ms": null, "status": "skipped", "skipped_reason": "node_missing", "error_class": null},\n'
    printf '      "lookup": {"executable_available": false, "executed": false, "exit_code": null, "duration_ms": null, "status": "skipped", "skipped_reason": "node_missing", "error_class": null},\n'
    printf '      "compare": {"executable_available": false, "executed": false, "exit_code": null, "duration_ms": null, "status": "skipped", "skipped_reason": "node_missing", "error_class": null},\n'
    printf '      "clear": {"executable_available": false, "executed": false, "exit_code": null, "duration_ms": null, "status": "skipped", "skipped_reason": "node_missing", "error_class": null}\n'
    printf '    }\n'
    printf '  },\n'
    printf '  "tools": {\n'
    printf '    "bwrap": %s,\n' "$(bool_word "$bwrap_ok")"
    printf '    "dbus_daemon": %s,\n' "$(bool_word "$dbus_daemon_ok")"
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
fi
mv "$tmp_path" "$out_path"

exit "$preflight_exit"
