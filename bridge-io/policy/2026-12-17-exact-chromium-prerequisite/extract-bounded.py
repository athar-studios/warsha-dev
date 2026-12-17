#!/usr/bin/env python3
"""Offline bounded ZIP preflight and streaming extraction helper.

Must be invoked via `/usr/bin/python3 -I -S`. Uses Python standard library only.
No network, socket, or subprocess imports.
"""

import argparse
import errno
import hashlib
import json
import os
import stat
import sys
import time
import zipfile
import zlib

CHUNK_SIZE = 65536  # 64 KiB max decompressed read chunk

# Hard plan ceilings from PLAN.v3.json (never exceeded even if inputs asks for more)
PLAN_MAX_ENTRY_UNCOMPRESSED_BYTES = 536870912      # 512 MiB
PLAN_MAX_STAGED_EXTRACTED_BYTES = 3221225472       # 3 GiB
PLAN_MAX_STAGED_TOTAL_BYTES = 6442450944           # 6 GiB
PLAN_MAX_ZIP_ENTRIES_PER_ARCHIVE = 100000
PLAN_MAX_ZIP_ENTRIES_TOTAL = 200000
PLAN_AGGREGATE_EXTRACT_SECONDS = 360.0
PLAN_TOTAL_ACTIVE_SECONDS = 2400.0

DEFAULT_LAYOUTS = {
    "chromium-1148": {
        "required": ["chrome-linux/chrome"],
        "optional_execs": [
            "chrome-linux/chrome_sandbox",
            "chrome-linux/chrome_crashpad_handler",
            "chrome-linux/chrome-wrapper",
            "chrome-linux/xdg-mime",
            "chrome-linux/xdg-settings",
            "chrome-linux/nacl_helper",
            "chrome-linux/nacl_helper_bootstrap",
        ],
    },
    "chromium_headless_shell-1148": {
        "required": ["chrome-linux/headless_shell"],
        "optional_execs": [
            "chrome-linux/chrome_crashpad_handler",
            "chrome-linux/chrome_sandbox",
        ],
    },
    "ffmpeg-1010": {
        "required": ["ffmpeg-linux"],
        "optional_execs": [],
    },
    "chromium-1255": {
        "required": ["chrome-linux64/chrome"],
        "optional_execs": [
            "chrome-linux64/chrome_sandbox",
            "chrome-linux64/chrome_crashpad_handler",
            "chrome-linux64/chrome-wrapper",
            "chrome-linux64/xdg-mime",
            "chrome-linux64/xdg-settings",
        ],
    },
    "chromium_headless_shell-1255": {
        "required": ["chrome-headless-shell-linux64/chrome-headless-shell"],
        "optional_execs": [
            "chrome-headless-shell-linux64/chrome_crashpad_handler",
        ],
    },
    "ffmpeg-1013": {
        "required": ["ffmpeg-linux"],
        "optional_execs": [],
    },
}


class ExtractError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def utc_now_iso():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def require_regular_non_symlink(path, label):
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        raise ExtractError("MISSING_FILE", f"{label} does not exist: {path}")
    if stat.S_ISLNK(st.st_mode):
        raise ExtractError("SYMLINK_REJECTED", f"{label} must not be a symlink: {path}")
    if not stat.S_ISREG(st.st_mode):
        raise ExtractError("NOT_REGULAR_FILE", f"{label} must be a regular file: {path}")
    return st


def sha256_regular_file(path):
    require_regular_non_symlink(path, "archive")
    h = hashlib.sha256()
    total = 0
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        while True:
            buf = os.read(fd, CHUNK_SIZE)
            if not buf:
                break
            h.update(buf)
            total += len(buf)
    finally:
        os.close(fd)
    return h.hexdigest(), total


def read_json_regular(path, label):
    require_regular_non_symlink(path, label)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        chunks = []
        while True:
            buf = os.read(fd, CHUNK_SIZE)
            if not buf:
                break
            chunks.append(buf)
        return json.loads(b"".join(chunks).decode("utf-8"))
    finally:
        os.close(fd)


def atomic_write_json(path, data):
    parent = os.path.dirname(os.path.abspath(path))
    st = os.lstat(parent)
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
        raise ExtractError("INVALID_PARENT", f"Parent must be a real directory: {parent}")
    payload = (json.dumps(data, indent=2, sort_keys=False) + "\n").encode("utf-8")
    tmp_path = f"{path}.tmp.{os.getpid()}"
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
    fd = os.open(tmp_path, flags, 0o644)
    try:
        view = memoryview(payload)
        written = 0
        while written < len(payload):
            n = os.write(fd, view[written:])
            if n <= 0:
                raise OSError(errno.EIO, "Short write")
            written += n
        os.fsync(fd)
    except Exception:
        os.close(fd)
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise
    os.close(fd)
    os.replace(tmp_path, path)


def load_or_init_ledger(ledger_path):
    try:
        st = os.lstat(ledger_path)
    except FileNotFoundError:
        return {
            "schema": "warsha-chromium-prereq-ledger/v1",
            "createdAt": utc_now_iso(),
            "updatedAt": utc_now_iso(),
            "activeSecondsTotal": 0.0,
            "aggregateFetchSeconds": 0.0,
            "aggregateExtractSeconds": 0.0,
            "networkBodyBytesTotal": 0,
            "downloadAttemptsTotal": 0,
            "attemptsPerTarget": {},
            "cliInvocationsPerVersion": {},
            "zipEntriesTotal": 0,
            "stagedExtractedBytes": 0,
            "stagedTotalBytes": 0,
            "targets": {},
        }
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        raise ExtractError("INVALID_LEDGER", f"Ledger must be a regular non-symlink file: {ledger_path}")
    return read_json_regular(ledger_path, "ledger")


def resolve_limits(inputs):
    b = inputs.get("budget") if isinstance(inputs.get("budget"), dict) else {}

    def bounded_int(key, default_val):
        val = b.get(key, default_val)
        if not isinstance(val, int) or val <= 0 or val > default_val:
            raise ExtractError("INVALID_BUDGET", f"Budget {key} must be positive integer <= {default_val}, got {val!r}")
        return val

    def bounded_float(key, default_val):
        val = b.get(key, default_val)
        if not isinstance(val, (int, float)) or val <= 0 or val > default_val:
            raise ExtractError("INVALID_BUDGET", f"Budget {key} must be positive number <= {default_val}, got {val!r}")
        return float(val)

    return {
        "max_entry_uncompressed_bytes": bounded_int("max_entry_uncompressed_bytes", PLAN_MAX_ENTRY_UNCOMPRESSED_BYTES),
        "max_staged_extracted_bytes": bounded_int("max_staged_extracted_bytes", PLAN_MAX_STAGED_EXTRACTED_BYTES),
        "max_staged_total_bytes": bounded_int("max_staged_total_bytes", PLAN_MAX_STAGED_TOTAL_BYTES),
        "max_zip_entries_per_archive": bounded_int("max_zip_entries_per_archive", PLAN_MAX_ZIP_ENTRIES_PER_ARCHIVE),
        "max_zip_entries_total": bounded_int("max_zip_entries_total", PLAN_MAX_ZIP_ENTRIES_TOTAL),
        "aggregate_extract_seconds": bounded_float("aggregate_extract_seconds", PLAN_AGGREGATE_EXTRACT_SECONDS),
        "total_active_seconds": bounded_float("total_active_seconds", PLAN_TOTAL_ACTIVE_SECONDS),
    }


def resolve_target_layout(inputs, dest, target_arg):
    dest_base = os.path.basename(os.path.abspath(dest))
    targets = inputs.get("targets")
    if not isinstance(targets, list) or len(targets) == 0:
        raise ExtractError("INVALID_INPUTS", "inputs.targets must be a non-empty list")

    matched = None
    for t in targets:
        if not isinstance(t, dict):
            continue
        t_id = t.get("id") or f"{t.get('version')}:{t.get('name')}:{t.get('revision')}"
        t_dest_base = os.path.basename(str(t.get("destination", "")))
        t_stage_name = t.get("stageName")
        if target_arg:
            if target_arg in (t_id, t_dest_base, t_stage_name):
                matched = t
                break
        else:
            if dest_base in (t_dest_base, t_stage_name):
                matched = t
                break

    if matched is None:
        raise ExtractError("UNKNOWN_TARGET", f"Could not match target in inputs (target={target_arg!r}, dest={dest_base!r})")

    layout_key = os.path.basename(str(matched.get("destination", ""))) or dest_base
    default_layout = DEFAULT_LAYOUTS.get(layout_key)

    req_execs = matched.get("requiredExecutables")
    if req_execs is None:
        if default_layout is None:
            raise ExtractError("MISSING_LAYOUT", f"No requiredExecutables layout for target {layout_key}")
        req_execs = list(default_layout["required"])
    elif not isinstance(req_execs, list) or len(req_execs) == 0:
        raise ExtractError("INVALID_LAYOUT", f"requiredExecutables must be a non-empty list for {layout_key}")

    opt_execs = matched.get("allowedExecutables")
    if opt_execs is None:
        opt_execs = list(default_layout["optional_execs"]) if default_layout else []
    elif not isinstance(opt_execs, list):
        raise ExtractError("INVALID_LAYOUT", f"allowedExecutables must be a list for {layout_key}")

    preserve_allow = matched.get("preserveZipExecAllowlist") or []
    if not isinstance(preserve_allow, list):
        raise ExtractError("INVALID_LAYOUT", f"preserveZipExecAllowlist must be a list for {layout_key}")

    target_id = matched.get("id") or f"{matched.get('version')}:{matched.get('name')}:{matched.get('revision')}"
    return {
        "targetId": target_id,
        "layoutKey": layout_key,
        "requiredExecutables": set(req_execs),
        "allowedExecutables": set(req_execs) | set(opt_execs),
        "preserveZipExecAllowlist": set(preserve_allow),
    }


def validate_and_normalize_zip_path(raw_name, is_dir):
    if not isinstance(raw_name, str) or len(raw_name) == 0:
        raise ExtractError("INVALID_PATH", "Empty ZIP entry filename")
    if "\x00" in raw_name:
        raise ExtractError("NUL_BYTE_PATH", f"NUL byte in ZIP entry path: {raw_name!r}")
    if "\\" in raw_name:
        raise ExtractError("BACKSLASH_PATH", f"Backslash in ZIP entry path: {raw_name!r}")
    if raw_name.startswith("/"):
        raise ExtractError("ABSOLUTE_PATH", f"Absolute path in ZIP entry: {raw_name!r}")
    if raw_name.startswith("//"):
        raise ExtractError("UNC_PATH", f"UNC prefix in ZIP entry: {raw_name!r}")
    if len(raw_name) >= 2 and raw_name[1] == ":" and raw_name[0].isalpha():
        raise ExtractError("DRIVE_PATH", f"Drive letter in ZIP entry: {raw_name!r}")

    trimmed = raw_name[:-1] if (is_dir and raw_name.endswith("/")) else raw_name
    if len(trimmed) == 0:
        raise ExtractError("EMPTY_NORMALIZED_PATH", f"Empty normalized ZIP path from: {raw_name!r}")

    parts = trimmed.split("/")
    for seg in parts:
        if seg == "" or seg == "." or seg == "..":
            raise ExtractError("UNSAFE_SEGMENT", f"Unsafe path segment {seg!r} in ZIP entry: {raw_name!r}")

    norm = "/".join(parts)
    if norm == "INSTALLATION_COMPLETE":
        raise ExtractError("RESERVED_MARKER_IN_ZIP", "Archive must not contain INSTALLATION_COMPLETE")
    return norm, parts


def precheck_central_directory(zf, ledger, limits):
    infolist = zf.infolist()
    if len(infolist) == 0:
        raise ExtractError("EMPTY_ARCHIVE", "ZIP archive contains zero entries")
    if len(infolist) > limits["max_zip_entries_per_archive"]:
        raise ExtractError(
            "ENTRY_LIMIT_EXCEEDED",
            f"Archive entry count {len(infolist)} exceeds per-archive limit {limits['max_zip_entries_per_archive']}",
        )
    if int(ledger.get("zipEntriesTotal", 0)) + len(infolist) > limits["max_zip_entries_total"]:
        raise ExtractError(
            "TOTAL_ENTRY_LIMIT_EXCEEDED",
            f"Total entry count {int(ledger.get('zipEntriesTotal', 0)) + len(infolist)} exceeds limit {limits['max_zip_entries_total']}",
        )

    seen_paths = set()
    dir_paths = set()
    file_paths = set()
    declared_uncompressed_total = 0
    validated_entries = []

    for info in infolist:
        if info.flag_bits & 0x1:
            raise ExtractError("ENCRYPTED_ENTRY", f"Encrypted ZIP entry rejected: {info.filename!r}")
        if info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise ExtractError(
                "UNSUPPORTED_COMPRESSION",
                f"Unsupported compression method {info.compress_type} on {info.filename!r}",
            )
        if info.compress_type == zipfile.ZIP_STORED and info.file_size != info.compress_size:
            raise ExtractError(
                "MALFORMED_STORED_ENTRY",
                f"STORED entry size mismatch ({info.file_size} != {info.compress_size}) on {info.filename!r}",
            )

        is_dir = info.is_dir()
        unix_mode = (info.external_attr >> 16) & 0xFFFF
        fmt = stat.S_IFMT(unix_mode)
        if fmt != 0:
            if is_dir and fmt != stat.S_IFDIR:
                raise ExtractError("SPECIAL_ENTRY_REJECTED", f"Non-directory mode {oct(unix_mode)} on dir entry {info.filename!r}")
            if not is_dir and fmt != stat.S_IFREG:
                raise ExtractError("SPECIAL_ENTRY_REJECTED", f"Symlink/special mode {oct(unix_mode)} rejected on {info.filename!r}")

        norm, parts = validate_and_normalize_zip_path(info.filename, is_dir)
        if norm in seen_paths:
            raise ExtractError("DUPLICATE_PATH", f"Duplicate normalized ZIP path: {norm!r}")
        seen_paths.add(norm)

        if is_dir:
            if info.file_size != 0:
                raise ExtractError("NONZERO_DIR_SIZE", f"Directory entry has non-zero size: {norm!r}")
            dir_paths.add(norm)
        else:
            if info.file_size < 0 or info.file_size > limits["max_entry_uncompressed_bytes"]:
                raise ExtractError(
                    "DECLARED_ENTRY_SIZE_EXCEEDED",
                    f"Entry {norm!r} declared size {info.file_size} exceeds limit {limits['max_entry_uncompressed_bytes']}",
                )
            declared_uncompressed_total += info.file_size
            file_paths.add(norm)

        validated_entries.append((info, is_dir, norm, parts, unix_mode))

    # Collision check between files and directories (including ancestor prefixes)
    overlap = dir_paths & file_paths
    if overlap:
        raise ExtractError("FILE_DIR_COLLISION", f"Path exists as both file and directory: {sorted(overlap)[0]!r}")

    for p in seen_paths:
        segs = p.split("/")
        for i in range(1, len(segs)):
            anc = "/".join(segs[:i])
            if anc in file_paths:
                raise ExtractError("FILE_DIR_COLLISION", f"File {anc!r} collides with ancestor of {p!r}")

    if int(ledger.get("stagedExtractedBytes", 0)) + declared_uncompressed_total > limits["max_staged_extracted_bytes"]:
        raise ExtractError(
            "DECLARED_EXTRACTED_BUDGET_EXCEEDED",
            "Declared archive uncompressed size exceeds remaining stagedExtractedBytes budget",
        )
    if int(ledger.get("stagedTotalBytes", 0)) + declared_uncompressed_total > limits["max_staged_total_bytes"]:
        raise ExtractError(
            "DECLARED_TOTAL_BUDGET_EXCEEDED",
            "Declared archive uncompressed size exceeds remaining stagedTotalBytes budget",
        )

    return validated_entries, declared_uncompressed_total


def verify_ancestor_and_realpath_dir(dest_real, rel_parts):
    cur = dest_real
    st_root = os.lstat(cur)
    if stat.S_ISLNK(st_root.st_mode) or not stat.S_ISDIR(st_root.st_mode):
        raise ExtractError("SYMLINK_ANCESTOR", f"Destination root is not a real directory: {cur}")

    for seg in rel_parts:
        cur = os.path.join(cur, seg)
        try:
            st = os.lstat(cur)
        except FileNotFoundError:
            try:
                os.mkdir(cur, 0o755)
            except FileExistsError:
                st = os.lstat(cur)
            else:
                os.chmod(cur, 0o755)
                st = os.lstat(cur)
        if stat.S_ISLNK(st.st_mode):
            raise ExtractError("SYMLINK_ANCESTOR", f"Symlink detected at directory component: {cur}")
        if not stat.S_ISDIR(st.st_mode):
            raise ExtractError("NOT_A_DIRECTORY", f"Non-directory detected at ancestor path: {cur}")
        cur_real = os.path.realpath(cur)
        if cur_real != dest_real and not cur_real.startswith(dest_real + os.sep):
            raise ExtractError("REALPATH_ESCAPE", f"Realpath escaped destination root: {cur_real}")
    return cur


def check_watchdogs(ledger, limits, started_monotonic):
    elapsed = time.monotonic() - started_monotonic
    if float(ledger.get("aggregateExtractSeconds", 0.0)) + elapsed > limits["aggregate_extract_seconds"]:
        raise ExtractError("EXTRACT_TIMEOUT", "Aggregate extraction wall-time ceiling exceeded")
    if float(ledger.get("activeSecondsTotal", 0.0)) + elapsed > limits["total_active_seconds"]:
        raise ExtractError("OUTER_WATCHDOG_TIMEOUT", "Shared 2400s outer active watchdog exceeded")


def extract_archive(args):
    started_monotonic = time.monotonic()
    archive_path = os.path.abspath(args.archive)
    dest_path = os.path.abspath(args.dest)
    ledger_path = os.path.abspath(args.ledger)
    inputs_path = os.path.abspath(args.inputs)
    manifest_path = os.path.abspath(args.manifest) if args.manifest else f"{dest_path}.manifest.json"

    inputs = read_json_regular(inputs_path, "inputs")
    limits = resolve_limits(inputs)
    target_info = resolve_target_layout(inputs, dest_path, args.target)
    ledger = load_or_init_ledger(ledger_path)

    check_watchdogs(ledger, limits, started_monotonic)

    # Refuse preexisting destination (including symlinks/files/dirs)
    try:
        os.lstat(dest_path)
    except FileNotFoundError:
        pass
    else:
        raise ExtractError("DEST_ALREADY_EXISTS", f"Staging destination already exists: {dest_path}")

    dest_parent = os.path.dirname(dest_path)
    try:
        parent_st = os.lstat(dest_parent)
    except FileNotFoundError:
        raise ExtractError("MISSING_DEST_PARENT", f"Destination parent directory does not exist: {dest_parent}")
    if stat.S_ISLNK(parent_st.st_mode) or not stat.S_ISDIR(parent_st.st_mode):
        raise ExtractError("INVALID_DEST_PARENT", f"Destination parent must be a real directory (not symlink): {dest_parent}")

    archive_sha256, archive_bytes = sha256_regular_file(archive_path)

    with zipfile.ZipFile(archive_path, "r") as zf:
        validated_entries, declared_uncompressed_total = precheck_central_directory(zf, ledger, limits)

        # Create fresh owned-0700 stage destination only after central directory passes
        os.mkdir(dest_path, 0o700)
        dest_real = os.path.realpath(dest_path)

        # Persist entry count immediately before writing any member
        ledger["zipEntriesTotal"] = int(ledger.get("zipEntriesTotal", 0)) + len(validated_entries)
        ledger["updatedAt"] = utc_now_iso()
        atomic_write_json(ledger_path, ledger)

        dir_records = []
        file_records = []
        extracted_bytes_this_archive = 0

        try:
            # First create explicit directory entries
            for info, is_dir, norm, parts, unix_mode in validated_entries:
                if not is_dir:
                    continue
                check_watchdogs(ledger, limits, started_monotonic)
                dir_abs = verify_ancestor_and_realpath_dir(dest_real, parts)
                os.chmod(dir_abs, 0o755)
                dir_records.append({
                    "path": norm,
                    "zipExternalMode": oct(unix_mode & 0o777),
                    "installedMode": "0o755",
                })

            # Stream regular files with pre-write byte accounting
            for info, is_dir, norm, parts, unix_mode in validated_entries:
                if is_dir:
                    continue
                check_watchdogs(ledger, limits, started_monotonic)
                parent_abs = verify_ancestor_and_realpath_dir(dest_real, parts[:-1])
                target_file = os.path.join(parent_abs, parts[-1])

                parent_real = os.path.realpath(parent_abs)
                if parent_real != dest_real and not parent_real.startswith(dest_real + os.sep):
                    raise ExtractError("REALPATH_ESCAPE", f"Parent realpath escaped destination: {parent_real}")

                zip_mode_masked = unix_mode & 0o777
                if norm in target_info["allowedExecutables"]:
                    safe_mode = 0o755
                elif norm in target_info["preserveZipExecAllowlist"] and (zip_mode_masked & 0o111) != 0:
                    safe_mode = 0o755
                else:
                    safe_mode = 0o644

                fd = os.open(target_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
                entry_written = 0
                crc = 0
                member_sha = hashlib.sha256()
                try:
                    with zf.open(info, "r") as member_stream:
                        while True:
                            check_watchdogs(ledger, limits, started_monotonic)
                            chunk = member_stream.read(CHUNK_SIZE)
                            if not chunk:
                                break
                            if len(chunk) > CHUNK_SIZE:
                                raise ExtractError("CHUNK_SIZE_VIOLATION", "Decompressed read exceeded 64 KiB cap")

                            # Check ACTUAL decompressed chunk length BEFORE writing
                            if entry_written + len(chunk) > limits["max_entry_uncompressed_bytes"]:
                                raise ExtractError(
                                    "ENTRY_OUTPUT_CAP_EXCEEDED",
                                    f"Entry {norm!r} actual output exceeds {limits['max_entry_uncompressed_bytes']} bytes",
                                )
                            if int(ledger["stagedExtractedBytes"]) + len(chunk) > limits["max_staged_extracted_bytes"]:
                                raise ExtractError(
                                    "STAGED_EXTRACTED_CAP_EXCEEDED",
                                    f"Actual extracted bytes exceed {limits['max_staged_extracted_bytes']} cap",
                                )
                            if int(ledger["stagedTotalBytes"]) + len(chunk) > limits["max_staged_total_bytes"]:
                                raise ExtractError(
                                    "STAGED_TOTAL_CAP_EXCEEDED",
                                    f"Total staged bytes exceed {limits['max_staged_total_bytes']} cap",
                                )

                            view = memoryview(chunk)
                            offset = 0
                            while offset < len(chunk):
                                n = os.write(fd, view[offset:])
                                if n <= 0:
                                    raise OSError(errno.EIO, "Short write during extraction")
                                offset += n

                            entry_written += len(chunk)
                            extracted_bytes_this_archive += len(chunk)
                            ledger["stagedExtractedBytes"] = int(ledger["stagedExtractedBytes"]) + len(chunk)
                            ledger["stagedTotalBytes"] = int(ledger["stagedTotalBytes"]) + len(chunk)
                            crc = zlib.crc32(chunk, crc)
                            member_sha.update(chunk)

                    if entry_written != info.file_size:
                        raise ExtractError(
                            "SIZE_MISMATCH_AT_EOF",
                            f"Entry {norm!r} size mismatch: wrote {entry_written}, header declared {info.file_size}",
                        )
                    if (crc & 0xFFFFFFFF) != (info.CRC & 0xFFFFFFFF):
                        raise ExtractError(
                            "CRC_MISMATCH_AT_EOF",
                            f"Entry {norm!r} CRC32 mismatch: got {crc:#x}, expected {info.CRC:#x}",
                        )

                    os.fchmod(fd, safe_mode)
                finally:
                    os.close(fd)

                file_records.append({
                    "path": norm,
                    "bytes": entry_written,
                    "sha256": member_sha.hexdigest(),
                    "crc32": info.CRC & 0xFFFFFFFF,
                    "zipExternalMode": oct(zip_mode_masked),
                    "installedMode": oct(safe_mode),
                })

            # Verify full extracted tree has zero symlinks/specials and required executables exist
            walk_file_count = 0
            for root_dir, dirnames, filenames in os.walk(dest_real, followlinks=False):
                for dname in dirnames:
                    dp = os.path.join(root_dir, dname)
                    dst = os.lstat(dp)
                    if stat.S_ISLNK(dst.st_mode) or not stat.S_ISDIR(dst.st_mode):
                        raise ExtractError("SYMLINK_IN_OUTPUT", f"Unexpected non-directory in output: {dp}")
                for fname in filenames:
                    fp = os.path.join(root_dir, fname)
                    fst = os.lstat(fp)
                    if stat.S_ISLNK(fst.st_mode) or not stat.S_ISREG(fst.st_mode):
                        raise ExtractError("SPECIAL_IN_OUTPUT", f"Unexpected symlink/special file in output: {fp}")
                    walk_file_count += 1

            if walk_file_count != len(file_records):
                raise ExtractError("OUTPUT_COUNT_MISMATCH", "Extracted regular file count mismatch")

            for req_rel in sorted(target_info["requiredExecutables"]):
                req_abs = os.path.join(dest_real, *req_rel.split("/"))
                req_st = require_regular_non_symlink(req_abs, f"required executable {req_rel}")
                if (req_st.st_mode & 0o777) != 0o755:
                    raise ExtractError("EXECUTABLE_MODE_INVALID", f"Required executable {req_rel} mode is not 0755")

            # Write helper-created INSTALLATION_COMPLETE provenance marker
            marker_path = os.path.join(dest_real, "INSTALLATION_COMPLETE")
            marker_payload = {
                "createdBy": "bridge-io/policy/2026-12-17-exact-chromium-prerequisite/extract-bounded.py",
                "provenance": "helper_bounded_offline_extraction",
                "publisherChecksumVerified": False,
                "dependenciesValidated": False,
                "browserLaunchTested": False,
                "targetId": target_info["targetId"],
                "layoutKey": target_info["layoutKey"],
                "archiveSha256": archive_sha256,
                "archiveBytes": archive_bytes,
                "extractedFiles": len(file_records),
                "extractedBytes": extracted_bytes_this_archive,
                "completedAt": utc_now_iso(),
            }
            marker_bytes = (json.dumps(marker_payload, indent=2) + "\n").encode("utf-8")
            mfd = os.open(marker_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
            try:
                written = 0
                mv = memoryview(marker_bytes)
                while written < len(marker_bytes):
                    n = os.write(mfd, mv[written:])
                    if n <= 0:
                        raise OSError(errno.EIO, "Short write on INSTALLATION_COMPLETE")
                    written += n
                os.fsync(mfd)
                os.fchmod(mfd, 0o644)
            finally:
                os.close(mfd)

            os.chmod(dest_real, 0o755)
        except zipfile.BadZipFile as exc:
            raise ExtractError("BAD_ZIP_OR_CRC", str(exc))
        finally:
            elapsed = time.monotonic() - started_monotonic
            ledger["aggregateExtractSeconds"] = round(float(ledger.get("aggregateExtractSeconds", 0.0)) + elapsed, 6)
            ledger["activeSecondsTotal"] = round(float(ledger.get("activeSecondsTotal", 0.0)) + elapsed, 6)
            ledger["updatedAt"] = utc_now_iso()
            atomic_write_json(ledger_path, ledger)

    manifest = {
        "schema": "warsha-chromium-prereq-extract-manifest/v1",
        "targetId": target_info["targetId"],
        "layoutKey": target_info["layoutKey"],
        "archivePath": archive_path,
        "archiveSha256": archive_sha256,
        "archiveBytes": archive_bytes,
        "destPath": dest_real,
        "declaredUncompressedBytes": declared_uncompressed_total,
        "actualExtractedBytes": extracted_bytes_this_archive,
        "entryCount": len(validated_entries),
        "fileCount": len(file_records),
        "dirCount": len(dir_records),
        "requiredExecutables": sorted(target_info["requiredExecutables"]),
        "installationCompleteMarker": os.path.join(dest_real, "INSTALLATION_COMPLETE"),
        "directories": dir_records,
        "files": file_records,
        "completedAt": utc_now_iso(),
    }
    atomic_write_json(manifest_path, manifest)
    return {
        "ok": True,
        "targetId": target_info["targetId"],
        "dest": dest_real,
        "manifest": manifest_path,
        "archiveSha256": archive_sha256,
        "extractedBytes": extracted_bytes_this_archive,
        "entryCount": len(validated_entries),
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description="Bounded offline ZIP extractor")
    parser.add_argument("--archive", required=True, help="Path to local ZIP archive")
    parser.add_argument("--dest", required=True, help="Fresh non-existing staging destination directory")
    parser.add_argument("--ledger", required=True, help="Persistent counters JSON file")
    parser.add_argument("--inputs", required=True, help="Dispatch inputs JSON file")
    parser.add_argument("--target", required=False, default=None, help="Optional target id or layout key")
    parser.add_argument("--manifest", required=False, default=None, help="Optional manifest output JSON path")
    args = parser.parse_args(argv)

    try:
        result = extract_archive(args)
        sys.stdout.write(json.dumps(result) + "\n")
        return 0
    except ExtractError as exc:
        sys.stderr.write(json.dumps({"ok": False, "code": exc.code, "error": exc.message}) + "\n")
        return 1
    except Exception as exc:
        sys.stderr.write(json.dumps({"ok": False, "code": "UNEXPECTED_ERROR", "error": f"{type(exc).__name__}: {exc}"}) + "\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
