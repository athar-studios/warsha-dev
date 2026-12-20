#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseAndValidateAddrInfo } from "./addr-info.mjs";

export const ALLOWLISTED_DBUS_SERVICES = Object.freeze([
  "org.freedesktop.secrets",
  "org.gnome.keyring",
]);

export const PROBE_STAGES = Object.freeze([
  "ip_addr",
  "list_names",
  "gdbus_owner",
  "read_alias",
  "store",
  "lookup",
  "compare",
  "clear",
]);

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function redactText(input, extraSecrets = []) {
  if (typeof input !== "string") return input;
  let text = input;

  const uniqueSecrets = Array.from(
    new Set(
      extraSecrets.filter((item) => typeof item === "string" && item.length > 0),
    ),
  ).sort((a, b) => b.length - a.length);

  for (const secret of uniqueSecrets) {
    text = text.replace(new RegExp(escapeRegex(secret), "g"), "[REDACTED]");
  }

  text = text
    .replace(/SYNTHETIC-TEST-TOKEN/g, "[REDACTED]")
    .replace(/Authorization\s*[:=]\s*(?:Bearer\s+)?\S+/gi, "[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._~+\/-]{8,}/gi, "[REDACTED]")
    .replace(/auth_token\s*[:=]\s*\S+/gi, "[REDACTED]")
    .replace(/unlock[_-]?password\s*[:=]\s*\S+/gi, "[REDACTED]")
    .replace(/(?:access_token|refresh_token|disposable_secret)\s*[:=]\s*\S+/gi, "[REDACTED]");

  return text;
}

export function redactDeep(value, extraSecrets = []) {
  if (typeof value === "string") {
    return redactText(value, extraSecrets);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDeep(item, extraSecrets));
  }
  if (typeof value === "object" && value !== null) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactDeep(v, extraSecrets);
    }
    return out;
  }
  return value;
}

export function classifyDbusError(stderrText = "", extraSecrets = []) {
  const safe = redactText(String(stderrText || ""), extraSecrets);
  const dbusErrorMatch = safe.match(/org\.freedesktop\.DBus\.Error\.[A-Za-z0-9_.]+/);
  if (dbusErrorMatch) {
    return dbusErrorMatch[0];
  }
  if (/Cannot autolaunch D-Bus|DBUS_SESSION_BUS_ADDRESS|Failed to connect|Connection refused|No such file or directory/i.test(safe)) {
    return "DBusConnectionFailed";
  }
  if (/Timed out|Timeout/i.test(safe)) {
    return "DBusTimeout";
  }
  if (/AccessDenied|Permission denied/i.test(safe)) {
    return "DBusAccessDenied";
  }
  if (/ServiceUnknown|was not provided by any \.service files/i.test(safe)) {
    return "DBusServiceUnknown";
  }
  if (/NoReply/i.test(safe)) {
    return "DBusNoReply";
  }
  if (/AuthFailed|Authentication/i.test(safe)) {
    return "DBusAuthFailed";
  }
  return "DBusCommandFailed";
}

export function createProbeRecord({
  executable_available,
  executed,
  exit_code,
  duration_ms,
  status,
  skipped_reason = null,
  error_class = null,
}) {
  if (status === "skipped") {
    return {
      executable_available: Boolean(executable_available),
      executed: false,
      exit_code: null,
      duration_ms: null,
      status: "skipped",
      skipped_reason: skipped_reason || "skipped",
      error_class: null,
    };
  }
  return {
    executable_available: Boolean(executable_available),
    executed: Boolean(executed),
    exit_code: typeof exit_code === "number" ? exit_code : null,
    duration_ms:
      executed && typeof duration_ms === "number" && Number.isFinite(duration_ms)
        ? Math.max(0, Math.round(duration_ms))
        : null,
    status: status === "pass" ? "pass" : "fail",
    skipped_reason: null,
    error_class: status === "pass" ? null : error_class || "ProbeFailed",
  };
}

export function extractAllowlistedServices(listNamesStdout) {
  if (typeof listNamesStdout !== "string") return [];
  const found = [];
  for (const name of ALLOWLISTED_DBUS_SERVICES) {
    const escaped = escapeRegex(name);
    const re = new RegExp(`['"]${escaped}['"]`);
    if (re.test(listNamesStdout)) {
      found.push(name);
    }
  }
  return found;
}

function parseOwnerPid(stdout) {
  if (typeof stdout !== "string") return null;
  const match = stdout.match(/\b(\d+)\b/);
  if (!match) return null;
  const pid = Number(match[1]);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

export function findExecutable(name, pathEnv = process.env.PATH || "/usr/bin:/bin") {
  if (typeof name !== "string" || name.length === 0) return null;
  if (name.includes("/")) {
    try {
      accessSync(name, constants.X_OK);
      return name;
    } catch {
      return null;
    }
  }
  for (const dir of String(pathEnv).split(":")) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // continue searching PATH
    }
  }
  return null;
}

function defaultRunner(cmd, args, options = {}) {
  const start = Date.now();
  const res = spawnSync(cmd, args, {
    input: options.input ?? undefined,
    encoding: "utf8",
    timeout: options.timeoutMs ?? 10000,
    stdio: [options.input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
  });
  const durationMs = Math.max(0, Date.now() - start);
  const exitCode = typeof res.status === "number" ? res.status : res.error ? 127 : 1;
  return {
    exitCode,
    stdout: typeof res.stdout === "string" ? res.stdout : "",
    stderr: typeof res.stderr === "string" ? res.stderr : res.error ? String(res.error.message) : "",
    durationMs,
  };
}

export function runDiagnostics(options = {}) {
  const hasExecutable =
    typeof options.hasExecutable === "function"
      ? options.hasExecutable
      : (name) => findExecutable(name) !== null;
  const runCmd = typeof options.runCommand === "function" ? options.runCommand : defaultRunner;

  const extraSecrets = Array.isArray(options.secretsToRedact)
    ? [...options.secretsToRedact]
    : [];

  const probeValue =
    typeof options.probeValue === "string" && options.probeValue.length > 0
      ? options.probeValue
      : randomBytes(18).toString("hex");
  extraSecrets.push(probeValue);

  const expectedKeyringPid =
    Number.isInteger(options.expectedKeyringPid) && options.expectedKeyringPid > 0
      ? options.expectedKeyringPid
      : null;

  const stages = {};
  let ipSanitized = null;
  let loAddr = "";

  // 1. ip_addr stage
  if (options.ipAddrResult) {
    const pre = options.ipAddrResult;
    if (!pre.executable_available) {
      stages.ip_addr = createProbeRecord({
        executable_available: false,
        executed: false,
        exit_code: null,
        duration_ms: null,
        status: "skipped",
        skipped_reason: pre.skipped_reason || "executable_missing",
      });
    } else if (!pre.executed) {
      stages.ip_addr = createProbeRecord({
        executable_available: true,
        executed: false,
        exit_code: null,
        duration_ms: null,
        status: "skipped",
        skipped_reason: pre.skipped_reason || "not_executed",
      });
    } else {
      const valid = Boolean(pre.valid);
      stages.ip_addr = createProbeRecord({
        executable_available: true,
        executed: true,
        exit_code: pre.exit_code,
        duration_ms: pre.duration_ms ?? 0,
        status: valid ? "pass" : "fail",
        error_class: valid ? null : pre.error_code || "AddrInfoValidationFailed",
      });
      if (valid) {
        loAddr = "127.0.0.1/8";
      }
      if (Array.isArray(pre.sanitized_interfaces)) {
        ipSanitized = pre.sanitized_interfaces;
      }
    }
  } else {
    const ipAvail = Boolean(hasExecutable("ip"));
    if (!ipAvail) {
      stages.ip_addr = createProbeRecord({
        executable_available: false,
        executed: false,
        exit_code: null,
        duration_ms: null,
        status: "skipped",
        skipped_reason: "executable_missing",
      });
    } else {
      const ipRes = runCmd("ip", ["-j", "addr", "show"]);
      if (ipRes.exitCode !== 0) {
        stages.ip_addr = createProbeRecord({
          executable_available: true,
          executed: true,
          exit_code: ipRes.exitCode,
          duration_ms: ipRes.durationMs,
          status: "fail",
          error_class: "IpCommandFailed",
        });
      } else {
        const parsed = parseAndValidateAddrInfo(ipRes.stdout);
        ipSanitized = parsed.sanitized_interfaces;
        loAddr = parsed.ok ? parsed.lo_addr : "";
        stages.ip_addr = createProbeRecord({
          executable_available: true,
          executed: true,
          exit_code: parsed.ok ? 0 : 1,
          duration_ms: ipRes.durationMs,
          status: parsed.ok ? "pass" : "fail",
          error_class: parsed.ok ? null : parsed.error_code,
        });
      }
    }
  }

  // 2. D-Bus probes via gdbus: list_names, gdbus_owner, read_alias
  const gdbusAvailable = Boolean(hasExecutable("gdbus"));
  let secretsBusListed = false;
  let keyringBusListed = false;
  let keyringOwnerPidMatches = false;
  let readAliasOk = false;
  let allowlistedServices = [];
  let secretsOwnerPid = null;

  if (!gdbusAvailable) {
    stages.list_names = createProbeRecord({
      executable_available: false,
      executed: false,
      exit_code: null,
      duration_ms: null,
      status: "skipped",
      skipped_reason: "executable_missing",
    });
    stages.gdbus_owner = createProbeRecord({
      executable_available: false,
      executed: false,
      exit_code: null,
      duration_ms: null,
      status: "skipped",
      skipped_reason: "executable_missing",
    });
    stages.read_alias = createProbeRecord({
      executable_available: false,
      executed: false,
      exit_code: null,
      duration_ms: null,
      status: "skipped",
      skipped_reason: "executable_missing",
    });
  } else {
    const listRes = runCmd("gdbus", [
      "call",
      "--session",
      "--dest",
      "org.freedesktop.DBus",
      "--object-path",
      "/org/freedesktop/DBus",
      "--method",
      "org.freedesktop.DBus.ListNames",
    ]);

    if (listRes.exitCode !== 0) {
      stages.list_names = createProbeRecord({
        executable_available: true,
        executed: true,
        exit_code: listRes.exitCode,
        duration_ms: listRes.durationMs,
        status: "fail",
        error_class: classifyDbusError(listRes.stderr, extraSecrets),
      });
      stages.gdbus_owner = createProbeRecord({
        executable_available: true,
        executed: false,
        exit_code: null,
        duration_ms: null,
        status: "skipped",
        skipped_reason: "list_names_failed",
      });
      stages.read_alias = createProbeRecord({
        executable_available: true,
        executed: false,
        exit_code: null,
        duration_ms: null,
        status: "skipped",
        skipped_reason: "list_names_failed",
      });
    } else {
      allowlistedServices = extractAllowlistedServices(listRes.stdout);
      secretsBusListed = allowlistedServices.includes("org.freedesktop.secrets");
      keyringBusListed = allowlistedServices.includes("org.gnome.keyring");

      stages.list_names = createProbeRecord({
        executable_available: true,
        executed: true,
        exit_code: 0,
        duration_ms: listRes.durationMs,
        status: "pass",
      });

      if (!secretsBusListed) {
        stages.gdbus_owner = createProbeRecord({
          executable_available: true,
          executed: false,
          exit_code: null,
          duration_ms: null,
          status: "skipped",
          skipped_reason: "secrets_service_absent",
        });
        stages.read_alias = createProbeRecord({
          executable_available: true,
          executed: false,
          exit_code: null,
          duration_ms: null,
          status: "skipped",
          skipped_reason: "secrets_service_absent",
        });
      } else {
        const ownerRes = runCmd("gdbus", [
          "call",
          "--session",
          "--dest",
          "org.freedesktop.DBus",
          "--object-path",
          "/org/freedesktop/DBus",
          "--method",
          "org.freedesktop.DBus.GetConnectionUnixProcessID",
          "org.freedesktop.secrets",
        ]);

        if (ownerRes.exitCode !== 0) {
          stages.gdbus_owner = createProbeRecord({
            executable_available: true,
            executed: true,
            exit_code: ownerRes.exitCode,
            duration_ms: ownerRes.durationMs,
            status: "fail",
            error_class: classifyDbusError(ownerRes.stderr, extraSecrets),
          });
        } else {
          secretsOwnerPid = parseOwnerPid(ownerRes.stdout);
          if (secretsOwnerPid === null) {
            stages.gdbus_owner = createProbeRecord({
              executable_available: true,
              executed: true,
              exit_code: 0,
              duration_ms: ownerRes.durationMs,
              status: "fail",
              error_class: "InvalidOwnerPidOutput",
            });
          } else if (expectedKeyringPid !== null && secretsOwnerPid === expectedKeyringPid) {
            keyringOwnerPidMatches = true;
            stages.gdbus_owner = createProbeRecord({
              executable_available: true,
              executed: true,
              exit_code: 0,
              duration_ms: ownerRes.durationMs,
              status: "pass",
            });
          } else {
            stages.gdbus_owner = createProbeRecord({
              executable_available: true,
              executed: true,
              exit_code: 0,
              duration_ms: ownerRes.durationMs,
              status: "fail",
              error_class:
                expectedKeyringPid === null ? "ExpectedKeyringPidMissing" : "OwnerPidMismatch",
            });
          }
        }

        const aliasRes = runCmd("gdbus", [
          "call",
          "--session",
          "--dest",
          "org.freedesktop.secrets",
          "--object-path",
          "/org/freedesktop/secrets",
          "--method",
          "org.freedesktop.Secret.Service.ReadAlias",
          "default",
        ]);

        if (aliasRes.exitCode === 0) {
          readAliasOk = true;
          stages.read_alias = createProbeRecord({
            executable_available: true,
            executed: true,
            exit_code: 0,
            duration_ms: aliasRes.durationMs,
            status: "pass",
          });
        } else {
          stages.read_alias = createProbeRecord({
            executable_available: true,
            executed: true,
            exit_code: aliasRes.exitCode,
            duration_ms: aliasRes.durationMs,
            status: "fail",
            error_class: classifyDbusError(aliasRes.stderr, extraSecrets),
          });
        }
      }
    }
  }

  // 3. secret-tool probes: store, lookup, compare, clear
  const secretToolAvailable = Boolean(hasExecutable("secret-tool"));
  let secretToolRoundtripOk = false;

  if (!secretToolAvailable) {
    for (const stageName of ["store", "lookup", "compare", "clear"]) {
      stages[stageName] = createProbeRecord({
        executable_available: false,
        executed: false,
        exit_code: null,
        duration_ms: null,
        status: "skipped",
        skipped_reason: "executable_missing",
      });
    }
  } else {
    const storeRes = runCmd(
      "secret-tool",
      [
        "store",
        "--label=Warsha preflight disposable",
        "warsha-preflight",
        "disposable",
      ],
      { input: probeValue },
    );

    if (storeRes.exitCode !== 0) {
      stages.store = createProbeRecord({
        executable_available: true,
        executed: true,
        exit_code: storeRes.exitCode,
        duration_ms: storeRes.durationMs,
        status: "fail",
        error_class: classifyDbusError(storeRes.stderr, extraSecrets),
      });
      for (const stageName of ["lookup", "compare", "clear"]) {
        stages[stageName] = createProbeRecord({
          executable_available: true,
          executed: false,
          exit_code: null,
          duration_ms: null,
          status: "skipped",
          skipped_reason: "store_failed",
        });
      }
    } else {
      stages.store = createProbeRecord({
        executable_available: true,
        executed: true,
        exit_code: 0,
        duration_ms: storeRes.durationMs,
        status: "pass",
      });

      const lookupRes = runCmd("secret-tool", [
        "lookup",
        "warsha-preflight",
        "disposable",
      ]);

      // Hold lookup output strictly in memory; never persist or return it.
      const lookedUpValue = typeof lookupRes.stdout === "string" ? lookupRes.stdout : "";
      if (lookedUpValue.length > 0) {
        extraSecrets.push(lookedUpValue);
      }

      let matched = false;
      if (lookupRes.exitCode !== 0) {
        stages.lookup = createProbeRecord({
          executable_available: true,
          executed: true,
          exit_code: lookupRes.exitCode,
          duration_ms: lookupRes.durationMs,
          status: "fail",
          error_class: classifyDbusError(lookupRes.stderr, extraSecrets),
        });
        stages.compare = createProbeRecord({
          executable_available: true,
          executed: false,
          exit_code: null,
          duration_ms: null,
          status: "skipped",
          skipped_reason: "lookup_failed",
        });
      } else {
        stages.lookup = createProbeRecord({
          executable_available: true,
          executed: true,
          exit_code: 0,
          duration_ms: lookupRes.durationMs,
          status: "pass",
        });

        const compareStart = Date.now();
        matched = lookedUpValue === probeValue;
        const compareDuration = Math.max(0, Date.now() - compareStart);
        stages.compare = createProbeRecord({
          executable_available: true,
          executed: true,
          exit_code: matched ? 0 : 1,
          duration_ms: compareDuration,
          status: matched ? "pass" : "fail",
          error_class: matched ? null : "LookupValueMismatch",
        });
      }

      // Always execute clear when store succeeded.
      const clearRes = runCmd("secret-tool", [
        "clear",
        "warsha-preflight",
        "disposable",
      ]);
      stages.clear = createProbeRecord({
        executable_available: true,
        executed: true,
        exit_code: clearRes.exitCode,
        duration_ms: clearRes.durationMs,
        status: clearRes.exitCode === 0 ? "pass" : "fail",
        error_class:
          clearRes.exitCode === 0 ? null : classifyDbusError(clearRes.stderr, extraSecrets),
      });

      secretToolRoundtripOk = matched && clearRes.exitCode === 0;
    }
  }

  const result = {
    lo_addr: loAddr,
    secrets: {
      secrets_bus_listed: secretsBusListed,
      keyring_bus_listed: keyringBusListed,
      keyring_owner_pid_matches: keyringOwnerPidMatches,
      read_alias_ok: readAliasOk,
      secret_tool_roundtrip_ok: secretToolRoundtripOk,
    },
    diagnostics: {
      stages,
      allowlisted_services: allowlistedServices,
      dbus_pids: {
        expected_keyring_pid: expectedKeyringPid,
        secrets_owner_pid: secretsOwnerPid,
      },
      ip_addr_raw: ipSanitized,
    },
  };

  return redactDeep(result, extraSecrets);
}

function parseCliArgs(argv) {
  const opts = {
    ipAvailable: null,
    ipExecuted: null,
    ipExit: null,
    ipDurationMs: 0,
    ipValid: false,
    ipErrorCode: null,
    ipJsonStdin: false,
    expectedKeyringPid: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--ip-available") {
      opts.ipAvailable = next === "true";
      i += 1;
    } else if (arg === "--ip-executed") {
      opts.ipExecuted = next === "true";
      i += 1;
    } else if (arg === "--ip-exit") {
      opts.ipExit = next === "null" ? null : Number(next);
      i += 1;
    } else if (arg === "--ip-duration-ms") {
      opts.ipDurationMs = Number(next);
      i += 1;
    } else if (arg === "--ip-valid") {
      opts.ipValid = next === "true";
      i += 1;
    } else if (arg === "--ip-error-code") {
      opts.ipErrorCode = next === "null" || next === "" ? null : next;
      i += 1;
    } else if (arg === "--ip-json-stdin") {
      opts.ipJsonStdin = true;
    } else if (arg === "--expected-keyring-pid") {
      const parsed = Number(next);
      opts.expectedKeyringPid = Number.isInteger(parsed) && parsed > 0 ? parsed : null;
      i += 1;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return opts;
}

function runCli(argv) {
  const opts = parseCliArgs(argv);
  const envPid = Number(process.env.KEYRING_PID || "");
  const expectedKeyringPid =
    opts.expectedKeyringPid ??
    (Number.isInteger(envPid) && envPid > 0 ? envPid : null);

  let ipAddrResult = null;
  if (opts.ipAvailable !== null) {
    let sanitizedInterfaces = null;
    let valid = opts.ipValid;
    let errorCode = opts.ipErrorCode;
    let exitCode = opts.ipExit;
    if (opts.ipJsonStdin) {
      const raw = readFileSync(0, "utf8");
      const parsed = parseAndValidateAddrInfo(raw);
      sanitizedInterfaces = parsed.sanitized_interfaces;
      valid = parsed.ok;
      errorCode = parsed.error_code;
      if (opts.ipExecuted && opts.ipExit === 0 && !parsed.ok) {
        exitCode = 1;
      }
    }
    ipAddrResult = {
      executable_available: opts.ipAvailable,
      executed: Boolean(opts.ipExecuted),
      exit_code: opts.ipExecuted ? exitCode : null,
      duration_ms: opts.ipExecuted ? opts.ipDurationMs : null,
      valid,
      error_code: errorCode,
      skipped_reason: opts.ipAvailable ? "not_executed" : "executable_missing",
      sanitized_interfaces: sanitizedInterfaces,
    };
  }

  const output = runDiagnostics({
    expectedKeyringPid,
    ipAddrResult,
  });

  process.stdout.write(`${JSON.stringify(output)}\n`);
}

const isMain =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  runCli(process.argv.slice(2));
}
