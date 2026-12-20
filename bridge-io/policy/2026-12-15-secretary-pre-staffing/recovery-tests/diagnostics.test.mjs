import assert from "node:assert/strict";
import test from "node:test";
import { PROBE_STAGES, runDiagnostics } from "../packet/probe-diagnostics.mjs";

const VALID_IP_JSON = JSON.stringify([
  {
    ifname: "lo",
    addr_info: [{ family: "inet", local: "127.0.0.1", prefixlen: 8, scope: "host" }],
  },
]);

function assertContractInvariants(res) {
  for (const stage of PROBE_STAGES) {
    const rec = res.diagnostics.stages[stage];
    assert.ok(rec, `missing stage ${stage}`);
    assert.equal(typeof rec.executable_available, "boolean");
    assert.equal(typeof rec.executed, "boolean");
    assert.ok(rec.status === "pass" || rec.status === "fail" || rec.status === "skipped");
    if (rec.status === "skipped") {
      assert.equal(rec.executed, false, `${stage} skipped must have executed=false`);
      assert.equal(rec.exit_code, null, `${stage} skipped must have exit_code=null`);
      assert.ok(
        typeof rec.skipped_reason === "string" && rec.skipped_reason.length > 0,
        `${stage} skipped must have skipped_reason`,
      );
    } else {
      assert.equal(rec.executed, true, `${stage} non-skipped must have executed=true`);
      assert.equal(typeof rec.exit_code, "number", `${stage} executed must have numeric exit_code`);
      assert.equal(typeof rec.duration_ms, "number", `${stage} executed must have numeric duration_ms`);
      assert.equal(rec.skipped_reason, null);
    }
  }
}

test("1. ListNames successful absent service -> downstream skipped", () => {
  const res = runDiagnostics({
    expectedKeyringPid: 1001,
    hasExecutable: (name) => name === "ip" || name === "gdbus",
    runCommand: (cmd, args) => {
      if (cmd === "ip") return { exitCode: 0, stdout: VALID_IP_JSON, stderr: "", durationMs: 2 };
      if (cmd === "gdbus" && args.includes("org.freedesktop.DBus.ListNames")) {
        return {
          exitCode: 0,
          stdout: "([':1.1', 'org.freedesktop.DBus'],)\n",
          stderr: "",
          durationMs: 4,
        };
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(" ")}`);
    },
  });

  assertContractInvariants(res);
  assert.equal(res.diagnostics.stages.list_names.status, "pass");
  assert.equal(res.diagnostics.stages.list_names.executed, true);
  assert.equal(res.diagnostics.stages.list_names.exit_code, 0);
  assert.equal(res.diagnostics.stages.gdbus_owner.status, "skipped");
  assert.equal(res.diagnostics.stages.gdbus_owner.skipped_reason, "secrets_service_absent");
  assert.equal(res.diagnostics.stages.read_alias.status, "skipped");
  assert.equal(res.secrets.secrets_bus_listed, false);
  assert.equal(res.secrets.keyring_bus_listed, false);
  assert.deepEqual(res.diagnostics.allowlisted_services, []);
});

test("2. ListNames command failure != absent service", () => {
  const res = runDiagnostics({
    hasExecutable: (name) => name === "ip" || name === "gdbus",
    runCommand: (cmd, args) => {
      if (cmd === "ip") return { exitCode: 0, stdout: VALID_IP_JSON, stderr: "", durationMs: 1 };
      if (cmd === "gdbus" && args.includes("org.freedesktop.DBus.ListNames")) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: "Error: GDBus.Error:org.freedesktop.DBus.Error.NoReply: Failed to connect",
          durationMs: 6,
        };
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(" ")}`);
    },
  });

  assertContractInvariants(res);
  assert.equal(res.diagnostics.stages.list_names.status, "fail");
  assert.equal(res.diagnostics.stages.list_names.executed, true);
  assert.equal(res.diagnostics.stages.list_names.exit_code, 1);
  assert.equal(res.diagnostics.stages.list_names.error_class, "org.freedesktop.DBus.Error.NoReply");
  assert.equal(res.diagnostics.stages.gdbus_owner.status, "skipped");
  assert.equal(res.diagnostics.stages.gdbus_owner.skipped_reason, "list_names_failed");
  assert.equal(res.diagnostics.stages.read_alias.status, "skipped");
  assert.equal(res.diagnostics.stages.read_alias.skipped_reason, "list_names_failed");
  assert.equal(res.secrets.secrets_bus_listed, false);
});

test("3. gdbus missing -> skipped not false probe failure", () => {
  const res = runDiagnostics({
    hasExecutable: (name) => name === "ip",
    runCommand: (cmd) => {
      if (cmd === "ip") return { exitCode: 0, stdout: VALID_IP_JSON, stderr: "", durationMs: 1 };
      throw new Error(`unexpected command: ${cmd}`);
    },
  });

  assertContractInvariants(res);
  for (const stage of ["list_names", "gdbus_owner", "read_alias"]) {
    assert.equal(res.diagnostics.stages[stage].executable_available, false);
    assert.equal(res.diagnostics.stages[stage].executed, false);
    assert.equal(res.diagnostics.stages[stage].exit_code, null);
    assert.equal(res.diagnostics.stages[stage].status, "skipped");
    assert.equal(res.diagnostics.stages[stage].skipped_reason, "executable_missing");
  }
  assert.equal(res.secrets.secrets_bus_listed, false);
  assert.equal(res.secrets.read_alias_ok, false);
});

test("4. owner mismatch after executed lookup", () => {
  const res = runDiagnostics({
    expectedKeyringPid: 4242,
    hasExecutable: (name) => name === "ip" || name === "gdbus",
    runCommand: (cmd, args) => {
      if (cmd === "ip") return { exitCode: 0, stdout: VALID_IP_JSON, stderr: "", durationMs: 1 };
      if (args.includes("org.freedesktop.DBus.ListNames")) {
        return {
          exitCode: 0,
          stdout: "([':1.2', 'org.freedesktop.secrets', 'org.gnome.keyring'],)\n",
          stderr: "",
          durationMs: 2,
        };
      }
      if (args.includes("org.freedesktop.DBus.GetConnectionUnixProcessID")) {
        return { exitCode: 0, stdout: "(uint32 9999,)\n", stderr: "", durationMs: 2 };
      }
      if (args.includes("org.freedesktop.Secret.Service.ReadAlias")) {
        return { exitCode: 0, stdout: "(objectpath '/',)\n", stderr: "", durationMs: 2 };
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(" ")}`);
    },
  });

  assertContractInvariants(res);
  assert.equal(res.secrets.secrets_bus_listed, true);
  assert.equal(res.secrets.keyring_bus_listed, true);
  assert.equal(res.secrets.keyring_owner_pid_matches, false);
  assert.equal(res.diagnostics.stages.gdbus_owner.executed, true);
  assert.equal(res.diagnostics.stages.gdbus_owner.exit_code, 0);
  assert.equal(res.diagnostics.stages.gdbus_owner.status, "fail");
  assert.equal(res.diagnostics.stages.gdbus_owner.error_class, "OwnerPidMismatch");
  assert.equal(res.diagnostics.dbus_pids.expected_keyring_pid, 4242);
  assert.equal(res.diagnostics.dbus_pids.secrets_owner_pid, 9999);
});

test("5. ReadAlias failure after executed lookup", () => {
  const res = runDiagnostics({
    expectedKeyringPid: 4242,
    hasExecutable: (name) => name === "ip" || name === "gdbus",
    runCommand: (cmd, args) => {
      if (cmd === "ip") return { exitCode: 0, stdout: VALID_IP_JSON, stderr: "", durationMs: 1 };
      if (args.includes("org.freedesktop.DBus.ListNames")) {
        return { exitCode: 0, stdout: "(['org.freedesktop.secrets'],)\n", stderr: "", durationMs: 2 };
      }
      if (args.includes("org.freedesktop.DBus.GetConnectionUnixProcessID")) {
        return { exitCode: 0, stdout: "(uint32 4242,)\n", stderr: "", durationMs: 2 };
      }
      if (args.includes("org.freedesktop.Secret.Service.ReadAlias")) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: "Error: GDBus.Error:org.freedesktop.DBus.Error.AccessDenied: locked",
          durationMs: 3,
        };
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(" ")}`);
    },
  });

  assertContractInvariants(res);
  assert.equal(res.secrets.keyring_owner_pid_matches, true);
  assert.equal(res.secrets.read_alias_ok, false);
  assert.equal(res.diagnostics.stages.gdbus_owner.status, "pass");
  assert.equal(res.diagnostics.stages.read_alias.executed, true);
  assert.equal(res.diagnostics.stages.read_alias.exit_code, 1);
  assert.equal(res.diagnostics.stages.read_alias.status, "fail");
  assert.equal(
    res.diagnostics.stages.read_alias.error_class,
    "org.freedesktop.DBus.Error.AccessDenied",
  );
});

test("6. store failure -> lookup/compare/clear skipped", () => {
  const called = [];
  const res = runDiagnostics({
    hasExecutable: (name) => name === "ip" || name === "secret-tool",
    runCommand: (cmd, args) => {
      called.push([cmd, ...args]);
      if (cmd === "ip") return { exitCode: 0, stdout: VALID_IP_JSON, stderr: "", durationMs: 1 };
      if (cmd === "secret-tool" && args[0] === "store") {
        return {
          exitCode: 1,
          stdout: "",
          stderr: "secret-tool: Cannot create an item in a locked collection",
          durationMs: 5,
        };
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(" ")}`);
    },
  });

  assertContractInvariants(res);
  assert.equal(res.diagnostics.stages.store.status, "fail");
  assert.equal(res.diagnostics.stages.store.executed, true);
  assert.equal(res.diagnostics.stages.store.exit_code, 1);
  for (const stage of ["lookup", "compare", "clear"]) {
    assert.equal(res.diagnostics.stages[stage].executable_available, true);
    assert.equal(res.diagnostics.stages[stage].status, "skipped");
    assert.equal(res.diagnostics.stages[stage].skipped_reason, "store_failed");
  }
  assert.equal(res.secrets.secret_tool_roundtrip_ok, false);
  assert.equal(called.some((c) => c[0] === "secret-tool" && c[1] === "clear"), false);
});

test("7. lookup mismatch -> cleanup clear executed if stored", () => {
  const probeValue = "DISPOSABLE_EXPECTED_1234";
  const wrongLookup = "UNEXPECTED_LOOKUP_STDOUT_5678";
  let clearCalled = false;

  const res = runDiagnostics({
    probeValue,
    hasExecutable: (name) => name === "ip" || name === "secret-tool",
    runCommand: (cmd, args) => {
      if (cmd === "ip") return { exitCode: 0, stdout: VALID_IP_JSON, stderr: "", durationMs: 1 };
      if (cmd === "secret-tool" && args[0] === "store") {
        return { exitCode: 0, stdout: "", stderr: "", durationMs: 2 };
      }
      if (cmd === "secret-tool" && args[0] === "lookup") {
        return { exitCode: 0, stdout: wrongLookup, stderr: "", durationMs: 2 };
      }
      if (cmd === "secret-tool" && args[0] === "clear") {
        clearCalled = true;
        return { exitCode: 0, stdout: "", stderr: "", durationMs: 2 };
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(" ")}`);
    },
  });

  assertContractInvariants(res);
  assert.equal(clearCalled, true);
  assert.equal(res.diagnostics.stages.store.status, "pass");
  assert.equal(res.diagnostics.stages.lookup.status, "pass");
  assert.equal(res.diagnostics.stages.compare.status, "fail");
  assert.equal(res.diagnostics.stages.compare.executed, true);
  assert.equal(res.diagnostics.stages.compare.exit_code, 1);
  assert.equal(res.diagnostics.stages.clear.executed, true);
  assert.equal(res.diagnostics.stages.clear.status, "pass");
  assert.equal(res.secrets.secret_tool_roundtrip_ok, false);

  const serialized = JSON.stringify(res);
  assert.equal(serialized.includes(probeValue), false);
  assert.equal(serialized.includes(wrongLookup), false);
});

test("8. sentinel secret redaction across success/failure outputs", () => {
  const disposableSecret = "SENTINEL_DISPOSABLE_SECRET_ABC987";
  const unlockSecret = "SENTINEL_UNLOCK_VALUE_XYZ654";

  const res = runDiagnostics({
    probeValue: disposableSecret,
    secretsToRedact: [unlockSecret],
    expectedKeyringPid: 777,
    hasExecutable: () => true,
    runCommand: (cmd, args) => {
      if (cmd === "ip") return { exitCode: 0, stdout: VALID_IP_JSON, stderr: "", durationMs: 1 };
      if (args.includes("org.freedesktop.DBus.ListNames")) {
        return {
          exitCode: 0,
          stdout: "(['org.freedesktop.secrets', 'org.gnome.keyring'],)\n",
          stderr: "",
          durationMs: 1,
        };
      }
      if (args.includes("org.freedesktop.DBus.GetConnectionUnixProcessID")) {
        return { exitCode: 0, stdout: "(uint32 777,)\n", stderr: "", durationMs: 1 };
      }
      if (args.includes("org.freedesktop.Secret.Service.ReadAlias")) {
        return {
          exitCode: 1,
          stdout: "",
          stderr:
            `Authorization: Bearer secret_bearer_token_12345 SYNTHETIC-TEST-TOKEN ` +
            `auth_token=tok_abc unlock_password=${unlockSecret} ${disposableSecret}`,
          durationMs: 1,
        };
      }
      if (cmd === "secret-tool" && args[0] === "store") {
        return { exitCode: 0, stdout: "", stderr: "", durationMs: 1 };
      }
      if (cmd === "secret-tool" && args[0] === "lookup") {
        return { exitCode: 0, stdout: disposableSecret, stderr: "", durationMs: 1 };
      }
      if (cmd === "secret-tool" && args[0] === "clear") {
        return {
          exitCode: 1,
          stdout: "",
          stderr: `Failed clearing ${disposableSecret} Authorization: Bearer abcdef123456`,
          durationMs: 1,
        };
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(" ")}`);
    },
  });

  assertContractInvariants(res);
  const serialized = JSON.stringify(res);
  const forbidden = [
    disposableSecret,
    unlockSecret,
    "SYNTHETIC-TEST-TOKEN",
    "secret_bearer_token_12345",
    "tok_abc",
    "abcdef123456",
    /Bearer\s+[A-Za-z0-9._~+\/-]{8,}/,
    /auth_token\s*[:=]\s*\S+/,
    /Authorization\s*[:=]\s*(?:Bearer\s+)?\S+/i,
    /unlock[_-]?password\s*[:=]\s*\S+/i,
  ];
  for (const item of forbidden) {
    if (typeof item === "string") {
      assert.equal(serialized.includes(item), false, `secret leaked: ${item}`);
    } else {
      assert.equal(item.test(serialized), false, `pattern leaked: ${item.source}`);
    }
  }
});
