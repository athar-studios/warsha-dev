#!/bin/sh
# POSIX /bin/sh bounded private process cleanup and keyring feeder management.
# Designed to be sourced by inside.sh (safe under `set -u`) or unit-tested standalone.

PRIVATE_FEEDER_PID=${PRIVATE_FEEDER_PID:-}
PRIVATE_CONSUMER_PID=${PRIVATE_CONSUMER_PID:-}
PRIVATE_DBUS_PID=${PRIVATE_DBUS_PID:-}
PRIVATE_FIFO_DIR=${PRIVATE_FIFO_DIR:-}
PRIVATE_TERM_TENTHS=${PRIVATE_TERM_TENTHS:-20}
PRIVATE_KILL_TENTHS=${PRIVATE_KILL_TENTHS:-10}

private_valid_pid() {
  case "${1:-}" in
    ''|*[!0-9]*) return 1 ;;
    0) return 1 ;;
    *) return 0 ;;
  esac
}

private_is_pid_alive() {
  _p_pid=${1:-}
  private_valid_pid "$_p_pid" || return 1
  if ! kill -0 "$_p_pid" 2>/dev/null; then
    return 1
  fi
  if [ -r "/proc/$_p_pid/stat" ]; then
    _p_state=$(sed -n 's/^.*) \([A-Za-z]\) .*/\1/p' "/proc/$_p_pid/stat" 2>/dev/null || true)
    if [ "$_p_state" = "Z" ] || [ "$_p_state" = "X" ]; then
      return 1
    fi
  fi
  return 0
}

private_reap_pid() {
  _r_pid=${1:-}
  private_valid_pid "$_r_pid" || return 0
  wait "$_r_pid" 2>/dev/null || true
  return 0
}

private_sleep_tenth() {
  sleep 0.1 2>/dev/null || sleep 1
}

private_register_dbus_pid() {
  _d_pid=${1:-}
  if private_valid_pid "$_d_pid"; then
    PRIVATE_DBUS_PID=$_d_pid
  fi
}

private_register_consumer_pid() {
  _c_pid=${1:-}
  if private_valid_pid "$_c_pid"; then
    PRIVATE_CONSUMER_PID=$_c_pid
  fi
}

private_register_feeder_pid() {
  _f_pid=${1:-}
  if private_valid_pid "$_f_pid"; then
    PRIVATE_FEEDER_PID=$_f_pid
  fi
}

private_terminate_pid() {
  _t_pid=${1:-}
  _t_term_tenths=${2:-$PRIVATE_TERM_TENTHS}
  _t_kill_tenths=${3:-$PRIVATE_KILL_TENTHS}

  private_valid_pid "$_t_pid" || return 0

  if ! private_is_pid_alive "$_t_pid"; then
    private_reap_pid "$_t_pid"
    return 0
  fi

  kill -TERM "$_t_pid" 2>/dev/null || true

  _t_i=0
  while [ "$_t_i" -lt "$_t_term_tenths" ]; do
    if ! private_is_pid_alive "$_t_pid"; then
      private_reap_pid "$_t_pid"
      return 0
    fi
    private_sleep_tenth
    _t_i=$((_t_i + 1))
  done

  if private_is_pid_alive "$_t_pid"; then
    kill -KILL "$_t_pid" 2>/dev/null || true
    _t_i=0
    while [ "$_t_i" -lt "$_t_kill_tenths" ]; do
      if ! private_is_pid_alive "$_t_pid"; then
        private_reap_pid "$_t_pid"
        return 0
      fi
      private_sleep_tenth
      _t_i=$((_t_i + 1))
    done
  fi

  private_reap_pid "$_t_pid"
  if private_is_pid_alive "$_t_pid"; then
    return 1
  fi
  return 0
}

private_cleanup_keyring_pair() {
  _term_tenths=${1:-$PRIVATE_TERM_TENTHS}
  _kill_tenths=${2:-$PRIVATE_KILL_TENTHS}

  _c_alive=0
  _f_alive=0

  if private_valid_pid "$PRIVATE_CONSUMER_PID"; then
    if private_is_pid_alive "$PRIVATE_CONSUMER_PID"; then
      _c_alive=1
      kill -TERM "$PRIVATE_CONSUMER_PID" 2>/dev/null || true
    else
      private_reap_pid "$PRIVATE_CONSUMER_PID"
      PRIVATE_CONSUMER_PID=""
    fi
  else
    PRIVATE_CONSUMER_PID=""
  fi

  if private_valid_pid "$PRIVATE_FEEDER_PID"; then
    if private_is_pid_alive "$PRIVATE_FEEDER_PID"; then
      _f_alive=1
      kill -TERM "$PRIVATE_FEEDER_PID" 2>/dev/null || true
    else
      private_reap_pid "$PRIVATE_FEEDER_PID"
      PRIVATE_FEEDER_PID=""
    fi
  else
    PRIVATE_FEEDER_PID=""
  fi

  if [ "$_c_alive" -eq 1 ] || [ "$_f_alive" -eq 1 ]; then
    _i=0
    while [ "$_i" -lt "$_term_tenths" ]; do
      if [ "$_c_alive" -eq 1 ] && ! private_is_pid_alive "$PRIVATE_CONSUMER_PID"; then
        private_reap_pid "$PRIVATE_CONSUMER_PID"
        PRIVATE_CONSUMER_PID=""
        _c_alive=0
      fi
      if [ "$_f_alive" -eq 1 ] && ! private_is_pid_alive "$PRIVATE_FEEDER_PID"; then
        private_reap_pid "$PRIVATE_FEEDER_PID"
        PRIVATE_FEEDER_PID=""
        _f_alive=0
      fi
      if [ "$_c_alive" -eq 0 ] && [ "$_f_alive" -eq 0 ]; then
        break
      fi
      private_sleep_tenth
      _i=$((_i + 1))
    done
  fi

  if [ "$_c_alive" -eq 1 ] || [ "$_f_alive" -eq 1 ]; then
    if [ "$_c_alive" -eq 1 ] && private_is_pid_alive "$PRIVATE_CONSUMER_PID"; then
      kill -KILL "$PRIVATE_CONSUMER_PID" 2>/dev/null || true
    fi
    if [ "$_f_alive" -eq 1 ] && private_is_pid_alive "$PRIVATE_FEEDER_PID"; then
      kill -KILL "$PRIVATE_FEEDER_PID" 2>/dev/null || true
    fi
    _i=0
    while [ "$_i" -lt "$_kill_tenths" ]; do
      if [ "$_c_alive" -eq 1 ] && ! private_is_pid_alive "$PRIVATE_CONSUMER_PID"; then
        private_reap_pid "$PRIVATE_CONSUMER_PID"
        PRIVATE_CONSUMER_PID=""
        _c_alive=0
      fi
      if [ "$_f_alive" -eq 1 ] && ! private_is_pid_alive "$PRIVATE_FEEDER_PID"; then
        private_reap_pid "$PRIVATE_FEEDER_PID"
        PRIVATE_FEEDER_PID=""
        _f_alive=0
      fi
      if [ "$_c_alive" -eq 0 ] && [ "$_f_alive" -eq 0 ]; then
        break
      fi
      private_sleep_tenth
      _i=$((_i + 1))
    done
  fi

  if private_valid_pid "$PRIVATE_CONSUMER_PID"; then
    private_reap_pid "$PRIVATE_CONSUMER_PID"
    if ! private_is_pid_alive "$PRIVATE_CONSUMER_PID"; then
      PRIVATE_CONSUMER_PID=""
    fi
  fi
  if private_valid_pid "$PRIVATE_FEEDER_PID"; then
    private_reap_pid "$PRIVATE_FEEDER_PID"
    if ! private_is_pid_alive "$PRIVATE_FEEDER_PID"; then
      PRIVATE_FEEDER_PID=""
    fi
  fi
}

private_cleanup_all() {
  _rc=0
  private_cleanup_keyring_pair "$PRIVATE_TERM_TENTHS" "$PRIVATE_KILL_TENTHS"
  if [ -n "$PRIVATE_CONSUMER_PID" ] || [ -n "$PRIVATE_FEEDER_PID" ]; then
    _rc=1
  fi

  if private_valid_pid "$PRIVATE_DBUS_PID"; then
    if private_terminate_pid "$PRIVATE_DBUS_PID" "$PRIVATE_TERM_TENTHS" "$PRIVATE_KILL_TENTHS"; then
      PRIVATE_DBUS_PID=""
    else
      _rc=1
    fi
  else
    PRIVATE_DBUS_PID=""
  fi

  if [ -n "$PRIVATE_FIFO_DIR" ]; then
    rm -f "$PRIVATE_FIFO_DIR/keyring.fifo" "$PRIVATE_FIFO_DIR/feeder.ctrl.fifo" 2>/dev/null || true
    PRIVATE_FIFO_DIR=""
  fi

  return "$_rc"
}

private_start_keyring_feeder() {
  if [ "$#" -lt 4 ]; then
    echo "private_start_keyring_feeder: usage <fifo_dir> <log_path> <secret_var_name> <consumer_bin> [args...]" >&2
    return 2
  fi

  _fifo_dir=$1
  _log_path=$2
  _secret_var=$3
  shift 3
  _consumer_bin=$1

  case "$_secret_var" in
    ''|[!A-Za-z_]*|*[!A-Za-z0-9_]*)
      echo "private_start_keyring_feeder: invalid secret variable name" >&2
      return 2
      ;;
  esac

  eval "_secret_val=\${$_secret_var:-}"
  unset "$_secret_var"

  if [ -z "$_secret_val" ]; then
    echo "private_start_keyring_feeder: empty unlock secret" >&2
    return 2
  fi

  if [ ! -d "$_fifo_dir" ]; then
    _secret_val=""
    unset _secret_val
    echo "private_start_keyring_feeder: missing fifo directory" >&2
    return 2
  fi

  if [ ! -x "$_consumer_bin" ]; then
    _secret_val=""
    unset _secret_val
    echo "private_start_keyring_feeder: consumer binary not executable: $_consumer_bin" >&2
    return 127
  fi

  PRIVATE_FIFO_DIR=$_fifo_dir
  _in_fifo="$_fifo_dir/keyring.fifo"
  _ctrl_fifo="$_fifo_dir/feeder.ctrl.fifo"
  rm -f "$_in_fifo" "$_ctrl_fifo" 2>/dev/null || true
  mkfifo -m 0600 "$_in_fifo" "$_ctrl_fifo" || {
    _secret_val=""
    unset _secret_val
    return 2
  }

  "$@" < "$_in_fifo" >>"$_log_path" 2>&1 &
  PRIVATE_CONSUMER_PID=$!

  (
    printf '%s\n' "$_secret_val"
    _secret_val=""
    exec cat < "$_ctrl_fifo"
  ) > "$_in_fifo" 2>/dev/null &
  PRIVATE_FEEDER_PID=$!

  _secret_val=""
  unset _secret_val
  return 0
}
