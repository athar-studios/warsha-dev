#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_COMMIT = "f67788c31b10b59b2d41dd12c3416759d0154df2";
const RUN_ID = "2026-12-15-secretary-pre-staffing";
const EXPECTED_TRANSPORT = "loopback-http-jsonrpc-via-audit-proxy";
const PROXY_URL = "http://127.0.0.1:18767/rpc";
const PROXY_HEALTH_URL = "http://127.0.0.1:18767/healthz";
const DAEMON_CONFIG = "/work/config/warsha/config.toml";

function parseArgs(argv) {
  const args = { locale: "", manifestPath: "", outDir: "", preflightPath: "" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];
    if (arg === "--locale") {
      args.locale = next;
      index += 1;
    } else if (arg === "--manifest") {
      args.manifestPath = next;
      index += 1;
    } else if (arg === "--out") {
      args.outDir = next;
      index += 1;
    } else if (arg === "--preflight") {
      args.preflightPath = next;
      index += 1;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return args;
}

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function artifact(text) {
  return { text, sha256: sha256(text) };
}

function redact(text) {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+\/-]{8,}/g, "Bearer [REDACTED]")
    .replace(/(auth_token\s*[:=]\s*)\S+/gi, "$1[REDACTED]")
    .replace(/SYNTHETIC-TEST-TOKEN/g, "[REDACTED]")
    .replace(/(Authorization\s*[:=]\s*)(?:Bearer\s+)?\S+/gi, "$1[REDACTED]");
}

function processStarttime(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const close = stat.lastIndexOf(")");
    const fields = stat.slice(close + 2).split(/\s+/);
    const starttime = Number(fields[19]);
    return Number.isFinite(starttime) ? starttime : null;
  } catch {
    return null;
  }
}

function spawnLogged(command, args, logPath, env = process.env) {
  const stream = createWriteStream(logPath, { flags: "a", mode: 0o600 });
  const child = spawn(command, args, {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.pipe(stream, { end: false });
  child.stderr.pipe(stream, { end: false });
  child.once("exit", () => stream.end());
  return child;
}

function waitForExit(child, timeoutMs = 15000) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // The process may have exited between the timeout and the kill.
      }
    }, timeoutMs);
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

async function stopProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return { code: child?.exitCode ?? null, signal: child?.signalCode ?? null };
  }
  const exited = waitForExit(child);
  child.kill("SIGTERM");
  return exited;
}

async function rpcViaProxy(method, params = {}) {
  const response = await fetch(PROXY_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await response.text();
  const body = JSON.parse(text);
  if (!response.ok || body.error) {
    throw new Error(`${method} failed through proxy`);
  }
  return body.result;
}

async function waitForProxy() {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await fetch(PROXY_HEALTH_URL);
      if (response.ok) return;
    } catch {
      // Proxy may not be listening yet.
    }
    await sleep(250);
  }
  throw new Error("proxy did not become ready");
}

async function waitForDaemonViaProxy() {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      await rpcViaProxy("health");
      return;
    } catch {
      await sleep(250);
    }
  }
  throw new Error("warshad did not become ready through proxy");
}

function socketInodes(pid) {
  const inodes = new Set();
  try {
    for (const entry of readdirSync(`/proc/${pid}/fd`)) {
      try {
        const target = readlinkSync(`/proc/${pid}/fd/${entry}`);
        const match = target.match(/^socket:\[(\d+)\]$/);
        if (match) inodes.add(match[1]);
      } catch {
        // FD may disappear during snapshot; ignore that entry.
      }
    }
  } catch {
    return inodes;
  }
  return inodes;
}

function decodeHexPort(hex) {
  return parseInt(hex, 16);
}

function tcpRowsByInode() {
  const rows = new Map();
  try {
    const lines = readFileSync("/proc/net/tcp", "utf8").split(/\r?\n/).slice(1);
    for (const line of lines) {
      if (!line.trim()) continue;
      const fields = line.trim().split(/\s+/);
      const local = fields[1]?.split(":") ?? [];
      const remote = fields[2]?.split(":") ?? [];
      const inode = fields[9];
      if (!inode) continue;
      rows.set(inode, {
        localPort: local[1] ? decodeHexPort(local[1]) : null,
        remotePort: remote[1] ? decodeHexPort(remote[1]) : null,
        state: fields[3],
      });
    }
  } catch {
    return rows;
  }
  return rows;
}

const socketAudit = {
  harness_only_proxy: true,
  proxy_only_daemon: true,
  daemon_rpc_peers_only_proxy: true,
};
let socketSnapshotSeen = false;

function observeSockets({ harnessPid, proxyPid, warshadPid }) {
  const ownerByInode = new Map();
  const pidByRole = [
    ["harness", harnessPid],
    ["proxy", proxyPid],
    ["warshad", warshadPid],
  ];
  for (const [role, pid] of pidByRole) {
    if (!pid) continue;
    for (const inode of socketInodes(pid)) {
      ownerByInode.set(inode, role);
    }
  }
  const rows = tcpRowsByInode();
  for (const [inode, row] of rows.entries()) {
    if (row.state !== "01") continue; // established only
    const owner = ownerByInode.get(inode);
    if (!owner) continue;
    socketSnapshotSeen = true;
    if (owner === "harness" && row.remotePort !== 18767) {
      socketAudit.harness_only_proxy = false;
    }
    if (owner === "proxy" && row.localPort !== 18767 && row.remotePort !== 18766) {
      socketAudit.proxy_only_daemon = false;
    }
    if (owner === "warshad" && row.localPort !== 18766) {
      socketAudit.daemon_rpc_peers_only_proxy = false;
    }
  }
}

function observeWhile(child, getPids) {
  const timer = setInterval(() => {
    try {
      observeSockets(getPids());
    } catch {
      // Socket snapshots are best-effort telemetry; failures leave audit false.
      socketAudit.harness_only_proxy = false;
      socketAudit.proxy_only_daemon = false;
      socketAudit.daemon_rpc_peers_only_proxy = false;
    }
  }, 50);
  return timer;
}

function execFileText(command, args) {
  return new Promise((resolve) => {
    execFile(command, args, { encoding: "utf8" }, (error, stdout) => {
      resolve(error ? "" : stdout);
    });
  });
}

async function collectNetworkRoutes() {
  const text = await execFileText("/usr/bin/ip", ["-j", "route", "show"]);
  if (!text.trim()) {
    return [{ destination: "unknown" }];
  }
  try {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) return [{ destination: "unknown" }];
    return parsed.map((route) => ({
      destination: String(route.dst ?? route.destination ?? "unknown"),
      ...(route.gateway ? { gateway: String(route.gateway) } : {}),
      ...(route.dev ? { device: String(route.dev) } : {}),
    }));
  } catch {
    return [{ destination: "unknown" }];
  }
}

function answersFromStatus(status, fixture) {
  if (status?.topic_answers) {
    return fixture.topic_order.map((topic) => status.topic_answers[topic]);
  }
  if (Array.isArray(status?.transcript)) {
    return fixture.topic_order.map((_topic, index) => status.transcript[index]?.answer);
  }
  return fixture.answers.map(() => undefined);
}

function transcriptTextFromStatus(status, fixture) {
  if (Array.isArray(status?.transcript)) {
    return `${JSON.stringify(status.transcript, null, 2)}\n`;
  }
  const entries = fixture.topic_order.map((topic, index) => ({
    topic,
    answer: status?.topic_answers?.[topic] ?? fixture.answers[index],
  }));
  return `${JSON.stringify(entries, null, 2)}\n`;
}

function staffingSpecText(staffing) {
  return String(staffing?.proposal?.spec_kit ?? staffing?.spec_kit ?? "");
}

function staffingRosterText(staffing) {
  return `${JSON.stringify(staffing?.proposal ?? staffing ?? {}, null, 2)}\n`;
}

function readLogText(filePath) {
  try {
    return existsSync(filePath) ? readFileSync(filePath, "utf8") : "";
  } catch {
    return "";
  }
}

const args = parseArgs(process.argv.slice(2));
if (args.locale !== "en" && args.locale !== "ar") {
  throw new Error("collector requires --locale en|ar");
}
if (!args.manifestPath || !args.outDir || !args.preflightPath) {
  throw new Error("collector requires --manifest, --out and --preflight");
}

const outDir = path.resolve(args.outDir);
mkdirSync(outDir, { recursive: true, mode: 0o700 });
const fixture = readJson(path.join(here, "fixtures", `${args.locale}.json`));
const preflight = readJson(args.preflightPath);
const binaryManifestBytes = readFileSync(args.manifestPath);
const binaryManifest = JSON.parse(binaryManifestBytes.toString("utf8"));
// Inside the sandbox the provenance-verified binary is always the read-only
// mount at /opt/warshad/warshad, regardless of the build-host path recorded
// in the separate prerequisite manifest.
const binaryPath = "/opt/warshad/warshad";
const binarySha256 = sha256(readFileSync(binaryPath));
const implementationManifestBytes = readFileSync(path.join(here, "manifest.json"));
const rolesFixtureBytes = readFileSync(path.join(here, "fixtures", "roles-set.json"));

const daemonArgs = [
  "--config",
  DAEMON_CONFIG,
  "--foreground",
  "--http-port",
  "18765",
  "--ws-port",
  "18766",
  "--bind-host",
  "127.0.0.1",
];

const proxyLedgerPath = path.join(outDir, "proxy-ledger.jsonl");
const proxyLogPath = path.join(outDir, "proxy.log");
const warshad1LogPath = path.join(outDir, "warshad-1.log");
const warshad2LogPath = path.join(outDir, "warshad-2.log");
const primaryOutPath = path.join(outDir, "run-primary.json");
const verifyOutPath = path.join(outDir, "run-verify.json");

let proxyChild = null;
let warshad1Child = null;
let warshad2Child = null;
let warshad1Telemetry = null;
let warshad2Telemetry = null;

try {
  proxyChild = spawnLogged(
    process.execPath,
    [
      path.join(here, "proxy.mjs"),
      "--listen",
      "127.0.0.1:18767",
      "--upstream",
      "http://127.0.0.1:18766/rpc",
      "--ledger",
      proxyLedgerPath,
      "--config",
      DAEMON_CONFIG,
    ],
    proxyLogPath,
  );
  await waitForProxy();

  warshad1Child = spawnLogged(binaryPath, daemonArgs, warshad1LogPath);
  warshad1Telemetry = {
    pid: warshad1Child.pid,
    starttime: processStarttime(warshad1Child.pid),
    waitid_exit: null,
    waitid_signal: null,
    exe_sha256: binarySha256,
  };
  await waitForDaemonViaProxy();

  const primaryChild = spawnLogged(
    process.execPath,
    [
      path.join(here, "run.mjs"),
      "--phase",
      "primary",
      "--locale",
      args.locale,
      "--proxy",
      PROXY_URL,
      "--out",
      primaryOutPath,
    ],
    path.join(outDir, "run-primary.log"),
  );
  const primaryTimer = observeWhile(primaryChild, () => ({
    harnessPid: primaryChild.pid,
    proxyPid: proxyChild?.pid,
    warshadPid: warshad1Child?.pid,
  }));
  const primaryExit = await waitForExit(primaryChild, 120000);
  clearInterval(primaryTimer);
  if (primaryExit.code !== 0) {
    throw new Error(`run.mjs primary phase failed with exit ${primaryExit.code}`);
  }
  const primary = readJson(primaryOutPath);
  const projectId = primary.project_id;

  const firstStop = await stopProcess(warshad1Child);
  warshad1Telemetry.waitid_exit = firstStop.code;
  warshad1Telemetry.waitid_signal = firstStop.signal;
  warshad1Child = null;

  warshad2Child = spawnLogged(binaryPath, daemonArgs, warshad2LogPath);
  warshad2Telemetry = {
    pid: warshad2Child.pid,
    starttime: processStarttime(warshad2Child.pid),
    waitid_exit: null,
    waitid_signal: null,
    exe_sha256: binarySha256,
  };
  await waitForDaemonViaProxy();

  const verifyChild = spawnLogged(
    process.execPath,
    [
      path.join(here, "run.mjs"),
      "--phase",
      "verify",
      "--locale",
      args.locale,
      "--project-id",
      projectId,
      "--proxy",
      PROXY_URL,
      "--out",
      verifyOutPath,
    ],
    path.join(outDir, "run-verify.log"),
  );
  const verifyTimer = observeWhile(verifyChild, () => ({
    harnessPid: verifyChild.pid,
    proxyPid: proxyChild?.pid,
    warshadPid: warshad2Child?.pid,
  }));
  const verifyExit = await waitForExit(verifyChild, 120000);
  clearInterval(verifyTimer);
  if (verifyExit.code !== 0) {
    throw new Error(`run.mjs verify phase failed with exit ${verifyExit.code}`);
  }
  const verify = readJson(verifyOutPath);

  const secondStop = await stopProcess(warshad2Child);
  warshad2Telemetry.waitid_exit = secondStop.code;
  warshad2Telemetry.waitid_signal = secondStop.signal;
  warshad2Child = null;

  await stopProcess(proxyChild);
  proxyChild = null;

  if (!socketSnapshotSeen) {
    socketAudit.harness_only_proxy = false;
    socketAudit.proxy_only_daemon = false;
    socketAudit.daemon_rpc_peers_only_proxy = false;
  }

  const ledgerText = existsSync(proxyLedgerPath)
    ? readFileSync(proxyLedgerPath, "utf8")
    : "";
  const ledgerMethods = ledgerText
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      try {
        return JSON.parse(line).method;
      } catch {
        return "";
      }
    })
    .filter((method) => typeof method === "string" && method.length > 0);

  const answers = answersFromStatus(primary.interview_status, fixture);
  if (answers.some((answer) => typeof answer !== "string")) {
    throw new Error("collector could not extract all frozen interview answers");
  }

  const specKitText = staffingSpecText(primary.staffing);
  const rosterPreText = staffingRosterText(primary.staffing);
  const rosterPostText = staffingRosterText(verify.staffing);
  const transcriptText = transcriptTextFromStatus(primary.interview_status, fixture);
  const specKitArtifact = artifact(specKitText);
  const rosterPreArtifact = artifact(rosterPreText);
  const rosterPostArtifact = artifact(rosterPostText);
  const transcriptArtifact = artifact(transcriptText);
  const ledgerArtifact = artifact(ledgerText);

  writeFileSync(path.join(outDir, "transcript.txt"), transcriptText, { mode: 0o600 });
  writeFileSync(path.join(outDir, "spec-kit.txt"), specKitText, { mode: 0o600 });
  writeFileSync(path.join(outDir, "roster.json"), rosterPreText, { mode: 0o600 });
  writeFileSync(path.join(outDir, "proxy-ledger-summary.json"), `${JSON.stringify({ methods: ledgerMethods }, null, 2)}\n`, {
    mode: 0o600,
  });

  const runsAfterInterview = Object.values(primary.runs_after_interview ?? {}).flat();
  const runsAfterRestart = Object.values(verify.runs_after_restart ?? {}).flat();
  const networkRoutes = await collectNetworkRoutes();

  const logsText = redact(
    [
      `warshad #1 pid=${warshad1Telemetry.pid} waitid_exit=${warshad1Telemetry.waitid_exit}`,
      readLogText(warshad1LogPath),
      `warshad #2 pid=${warshad2Telemetry.pid} waitid_exit=${warshad2Telemetry.waitid_exit}`,
      readLogText(warshad2LogPath),
      readLogText(proxyLogPath),
      readLogText(path.join(outDir, "run-primary.log")),
      readLogText(path.join(outDir, "run-verify.log")),
      "collector: awaiting_owner_staffing",
    ].join("\n"),
  );

  const evidence = {
    schema: "warsha-secretary-evidence/v1",
    run_id: RUN_ID,
    locale: args.locale,
    source_commit: SOURCE_COMMIT,
    implementation_manifest_sha256: sha256(implementationManifestBytes),
    roles_set_sha256: sha256(rolesFixtureBytes),
    transport: EXPECTED_TRANSPORT,
    binary_manifest: {
      ...binaryManifest,
      binary_path: "/opt/warshad/warshad",
      binary_manifest_sha256: sha256(binaryManifestBytes),
    },
    binary: { path: "/opt/warshad/warshad", sha256: binarySha256 },
    preflight,
    collector: {
      warshad1: warshad1Telemetry,
      warshad2: warshad2Telemetry,
      socket_audit: socketAudit,
      network_routes: networkRoutes,
    },
    raw_artifacts: {
      transcript: transcriptArtifact,
      spec_kit: specKitArtifact,
      roster: rosterPostArtifact,
      proxy_ledger: ledgerArtifact,
    },
    project: primary.project,
    project_after_restart: verify.project_after_restart,
    projects_before: primary.projects_before,
    projects_after_interview: primary.projects_after_interview,
    projects_after_restart: verify.projects_after_restart,
    interview: {
      project_id: projectId,
      seed_idea: fixture.seed_idea,
      answers,
      transcript_text_sha256: transcriptArtifact.sha256,
      staffing_status: primary.staffing?.status ?? verify.staffing?.status ?? null,
      revision: primary.staffing?.revision ?? null,
    },
    persistence: {
      pre: {
        spec_kit_sha256: specKitArtifact.sha256,
        roster_sha256: rosterPreArtifact.sha256,
        revision: primary.staffing?.revision ?? null,
      },
      post: {
        spec_kit_sha256: sha256(staffingSpecText(verify.staffing)),
        roster_sha256: rosterPostArtifact.sha256,
        revision: verify.staffing?.revision ?? null,
      },
    },
    proxy_ledger_summary: { methods: ledgerMethods },
    runs: {
      before: [],
      after_interview: runsAfterInterview,
      after_restart: runsAfterRestart,
      events_calls: ledgerMethods.filter((method) => method === "runs.events").length,
    },
    usage: primary.usage,
    usage_after_restart: verify.usage,
    logs_text: logsText,
    checkpoint: "awaiting_owner_staffing",
  };

  writeFileSync(path.join(outDir, "evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`, {
    mode: 0o600,
  });
  appendFileSync(path.join(outDir, "collector.log"), "collector: evidence written\n", {
    mode: 0o600,
  });
  console.log(JSON.stringify({ ok: true, locale: args.locale, project_id: projectId }));
} catch (error) {
  if (warshad1Child) await stopProcess(warshad1Child);
  if (warshad2Child) await stopProcess(warshad2Child);
  if (proxyChild) await stopProcess(proxyChild);
  console.error(redact(error instanceof Error ? error.message : String(error)));
  process.exit(1);
}
