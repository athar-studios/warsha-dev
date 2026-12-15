#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const packetDir = path.join(here, "packet");
const fixturesDir = path.join(packetDir, "fixtures");

const validatorArgIndex = process.argv.indexOf("--validator");
const validatorPath =
  validatorArgIndex >= 0
    ? path.resolve(process.argv[validatorArgIndex + 1])
    : path.join(here, "validate.mjs");

const SOURCE_COMMIT = "f67788c31b10b59b2d41dd12c3416759d0154df2";
const RUN_ID = "2026-12-15-secretary-pre-staffing";
const PROJECT_ID = "123e4567-e89b-42d3-a456-426614174000";
const OTHER_PROJECT_ID = "123e4567-e89b-42d3-a456-426614174001";

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function artifact(text) {
  return { text, sha256: sha256(text) };
}

function ledgerLine(method, seq) {
  return {
    seq,
    method,
    decision: "allow",
    status: 200,
    params_keys: [],
    request_sha256: sha256(`request:${seq}:${method}`),
    response_sha256: sha256(`response:${seq}:${method}`),
  };
}

function setLedger(evidence, methods) {
  const counts = {};
  for (const method of methods) {
    counts[method] = (counts[method] ?? 0) + 1;
  }
  const text = `${methods.map((method, index) => JSON.stringify(ledgerLine(method, index + 1))).join("\n")}\n`;
  evidence.proxy_ledger_summary = { methods: [...methods], counts };
  evidence.raw_artifacts.proxy_ledger = artifact(text);
}

function usageSnapshot(requests) {
  return {
    subscription_window: {
      five_hour: { cost_cents: 0, requests },
      seven_day: { cost_cents: 0, requests },
    },
    by_time: [
      {
        period: "2026-12-15",
        cost_cents: 0,
        prompt_tokens: 0,
        completion_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        requests,
      },
    ],
    by_dimension: [
      {
        dimension: "agent_role",
        key: '"secretary"',
        cost_cents: 0,
        prompt_tokens: 0,
        completion_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        requests,
      },
    ],
  };
}

function buildPositiveEvidence(locale) {
  const fixture = readJson(path.join(fixturesDir, `${locale}.json`));
  const rolesFixtureBytes = readFileSync(path.join(fixturesDir, "roles-set.json"));
  const implementationManifestBytes = readFileSync(path.join(packetDir, "manifest.json"));
  const binarySha256 = sha256(`synthetic-warshad-${locale}`);
  const project = { id: PROJECT_ID, ...fixture.create_pending };

  const transcriptText = `${JSON.stringify(
    fixture.answers.map((answer, index) => ({
      topic: fixture.topic_order[index],
      answer,
    })),
    null,
    2,
  )}\n`;
  const specKitText = `${fixture.create_pending.description}\n${fixture.answers.join("\n")}\n`;
  const rosterText = `${JSON.stringify(
    {
      project_id: PROJECT_ID,
      revision: 1,
      status: "proposed",
      proposal: {
        roster: {
          project_id: PROJECT_ID,
          status: "proposed",
          members: [
            { expert_id: "product/product-manager", role: "pm", core: true },
            { expert_id: "builtin/secretary", role: "secretary", core: true },
            { expert_id: "testing/testing-reality-checker", role: "reviewer", core: true },
          ],
        },
        spec_kit: specKitText,
      },
    },
    null,
    2,
  )}\n`;

  const evidence = {
    schema: "warsha-secretary-evidence/v1",
    run_id: RUN_ID,
    locale,
    source_commit: SOURCE_COMMIT,
    implementation_manifest_sha256: sha256(implementationManifestBytes),
    roles_set_sha256: sha256(rolesFixtureBytes),
    transport: "loopback-http-jsonrpc-via-audit-proxy",
    binary_manifest: {
      schema: "warsha-binary-manifest/v1",
      source_commit: SOURCE_COMMIT,
      clean_worktree: true,
      git_root_tree_sha256: "a".repeat(64),
      build_command: "cargo build --locked -p warshad --bin warshad",
      build_exit: 0,
      build_timestamp_utc: "2026-12-15T00:00:00Z",
      build_log_path: "prerequisites/build.log",
      build_log_sha256: "b".repeat(64),
      binary_path: "/opt/warshad/warshad",
      binary_sha256: binarySha256,
      fresh_baseline_ref: SOURCE_COMMIT,
    },
    binary: { path: "/opt/warshad/warshad", sha256: binarySha256 },
    preflight: {
      exit: 0,
      node_version: "v20.0.0",
      git_version: "git version 2.0.0",
      lo_up: true,
      lo_addr: "127.0.0.1/8",
      non_loopback_routes: 0,
      sys_bind: false,
      host_home_mount: false,
      run_private: true,
      secrets: {
        secrets_bus_listed: true,
        keyring_bus_listed: true,
        keyring_owner_pid_matches: true,
        read_alias_ok: true,
        secret_tool_roundtrip_ok: true,
      },
      tools: {
        bwrap: true,
        dbus_run_session: true,
        gnome_keyring_daemon: true,
        node: true,
        git: true,
      },
      namespaces: { mnt: 1, net: 2, pid: 3, user: 4, ipc: 5, uts: 6 },
    },
    collector: {
      warshad1: { pid: 1101, starttime: 10001, waitid_exit: 0, exe_sha256: binarySha256 },
      warshad2: { pid: 1202, starttime: 20002, waitid_exit: 0, exe_sha256: binarySha256 },
      socket_audit: {
        harness_only_proxy: true,
        proxy_only_daemon: true,
        daemon_rpc_peers_only_proxy: true,
      },
      network_routes: [{ destination: "127.0.0.0/8", device: "lo" }],
    },
    raw_artifacts: {
      transcript: artifact(transcriptText),
      spec_kit: artifact(specKitText),
      roster: artifact(rosterText),
      proxy_ledger: artifact(""),
    },
    project,
    project_after_restart: { ...project },
    projects_before: [],
    projects_after_interview: [PROJECT_ID],
    projects_after_restart: [PROJECT_ID],
    interview: {
      project_id: PROJECT_ID,
      seed_idea: fixture.seed_idea,
      answers: [...fixture.answers],
      transcript_text_sha256: sha256(transcriptText),
      staffing_status: "proposed",
      revision: 1,
    },
    persistence: {
      pre: {
        spec_kit_sha256: sha256(specKitText),
        roster_sha256: sha256(rosterText),
        revision: 1,
      },
      post: {
        spec_kit_sha256: sha256(specKitText),
        roster_sha256: sha256(rosterText),
        revision: 1,
      },
    },
    proxy_ledger_summary: { methods: [], counts: {} },
    runs: { before: [], after_interview: [], after_restart: [], events_calls: 0 },
    usage: usageSnapshot(8),
    usage_after_restart: usageSnapshot(8),
    logs_text:
      "collector: warshad #1 started\ncollector: warshad #1 stopped\ncollector: warshad #2 started\ncollector: awaiting_owner_staffing\n",
    checkpoint: "awaiting_owner_staffing",
  };

  setLedger(evidence, [
    "health",
    "roles.list",
    "roles.set",
    "projects.list",
    "projects.create_pending",
    "budget.set",
    "budget.show",
    "interview.start",
    ...Array.from({ length: 7 }, () => "interview.turn"),
    "interview.status",
    "staffing.get",
    "projects.list",
    "runs.list",
    "usage.by_dimension",
    "usage.by_time",
    "usage.subscription_window",
    "health",
    "projects.list",
    "projects.get",
    "interview.status",
    "staffing.get",
    "runs.list",
    "usage.by_dimension",
    "usage.by_time",
    "usage.subscription_window",
  ]);

  return evidence;
}

function runValidator(evidence) {
  const dir = mkdtempSync(path.join(tmpdir(), "warsha-secretary-nc-"));
  try {
    const evidencePath = path.join(dir, "evidence.json");
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
    const result = spawnSync(process.execPath, [validatorPath, evidencePath], {
      encoding: "utf8",
    });
    return {
      status: result.status,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function expectPass(locale) {
  const result = runValidator(buildPositiveEvidence(locale));
  assert.equal(result.status, 0, `positive ${locale} failed: ${result.stderr}`);
  assert.match(result.stdout, /"ok":true/);
}

function expectReject(code, mutate) {
  const evidence = buildPositiveEvidence("en");
  mutate(evidence);
  const result = runValidator(evidence);
  assert.equal(result.status, 1, `expected exit 1 for ${code}, got ${result.status}: ${result.stderr}`);
  assert.ok(
    result.stderr.includes(code),
    `expected ${code} in stderr, got: ${result.stderr}`,
  );
}

test("positive EN fixture passes", () => {
  expectPass("en");
});

test("positive AR fixture passes", () => {
  expectPass("ar");
});

test("NC page-fixture -> E_TRANSPORT", () => {
  expectReject("E_TRANSPORT", (evidence) => {
    evidence.transport = "page-fixture";
  });
});

test("NC wrong-source -> E_SOURCE", () => {
  expectReject("E_SOURCE", (evidence) => {
    evidence.source_commit = "0".repeat(40);
  });
});

test("NC wrong-binary-hash -> E_BINARY_HASH", () => {
  expectReject("E_BINARY_HASH", (evidence) => {
    evidence.binary.sha256 = "0".repeat(64);
  });
});

test("NC missing-raw-file -> E_RAW_MISSING", () => {
  expectReject("E_RAW_MISSING", (evidence) => {
    delete evidence.raw_artifacts.spec_kit.text;
  });
});

test("NC tampered-transcript-bytes -> E_RAW_HASH", () => {
  expectReject("E_RAW_HASH", (evidence) => {
    evidence.raw_artifacts.transcript.text += "tampered\n";
  });
});

test("NC different-postrestart-project -> E_IDENTITY", () => {
  expectReject("E_IDENTITY", (evidence) => {
    evidence.projects_after_restart = [OTHER_PROJECT_ID];
  });
});

test("NC same-process-no-exit -> E_RESTART", () => {
  expectReject("E_RESTART", (evidence) => {
    evidence.collector.warshad2.pid = evidence.collector.warshad1.pid;
    evidence.collector.warshad2.starttime = evidence.collector.warshad1.starttime;
    evidence.collector.warshad2.waitid_exit = null;
  });
});

test("NC changed-spec-or-roster -> E_PERSISTENCE", () => {
  expectReject("E_PERSISTENCE", (evidence) => {
    evidence.persistence.post.spec_kit_sha256 = "f".repeat(64);
  });
});

test("NC agent-approval -> E_FORBIDDEN_MUTATION", () => {
  expectReject("E_FORBIDDEN_MUTATION", (evidence) => {
    setLedger(evidence, [...evidence.proxy_ledger_summary.methods, "staffing.approve"]);
  });
});

test("NC nonzero-runs -> E_RUNS_NONZERO", () => {
  expectReject("E_RUNS_NONZERO", (evidence) => {
    evidence.runs.after_restart = [{ id: "synthetic-run" }];
  });
});

test("NC unauthorized-route-in-otherwise-valid-collector -> E_NETWORK", () => {
  expectReject("E_NETWORK", (evidence) => {
    evidence.collector.network_routes.push({ destination: "198.51.100.10", device: "eth0" });
  });
});

test("NC synthetic-token-in-log -> E_SECRET", () => {
  expectReject("E_SECRET", (evidence) => {
    evidence.logs_text += "SYNTHETIC-TEST-TOKEN\n";
  });
});

test("NC daemon-usage-counter-mismatch-vs-proxy-ledger -> E_COUNTER_MISMATCH", () => {
  expectReject("E_COUNTER_MISMATCH", (evidence) => {
    evidence.usage.subscription_window.five_hour.requests = 7;
    evidence.usage_after_restart.subscription_window.five_hour.requests = 7;
  });
});
