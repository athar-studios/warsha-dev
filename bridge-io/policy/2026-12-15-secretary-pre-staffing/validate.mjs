#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE_COMMIT = "f67788c31b10b59b2d41dd12c3416759d0154df2";
const RUN_ID = "2026-12-15-secretary-pre-staffing";
const EXPECTED_TRANSPORT = "loopback-http-jsonrpc-via-audit-proxy";
const EXPECTED_BINARY_PATH = "/opt/warshad/warshad";
const EXPECTED_BINARY_MANIFEST_PATH = "/opt/warshad/binary-manifest.json";
const EXPECTED_BUILD_COMMAND = "cargo build --locked -p warshad --bin warshad";
const ALLOWED_METHODS = new Set([
  "health",
  "roles.list",
  "roles.set",
  "projects.list",
  "projects.create_pending",
  "projects.get",
  "budget.set",
  "budget.show",
  "interview.start",
  "interview.turn",
  "interview.status",
  "staffing.get",
  "runs.list",
  "usage.by_dimension",
  "usage.by_time",
  "usage.subscription_window",
]);
const FORBIDDEN_METHODS = new Set([
  "staffing.approve",
  "staffing.edit",
  "staffing.restaff",
  "gates.approve",
  "gates.reject",
  "gates.request_changes",
  "runs.start",
  "runs.resume",
  "runs.advance",
  "runs.events",
]);

const here = path.dirname(fileURLToPath(import.meta.url));
const packetDir = path.join(here, "packet");
const implementationManifestPath = path.join(packetDir, "manifest.json");
const fixturesDir = path.join(packetDir, "fixtures");

class ValidationFailure extends Error {
  constructor(code, exitCode, message) {
    super(message);
    this.code = code;
    this.exitCode = exitCode;
  }
}

function fail(code, exitCode, message) {
  throw new ValidationFailure(code, exitCode, message);
}

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHex64(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => deepEqual(item, b[index]))
    );
  }
  if (isRecord(a) && isRecord(b)) {
    const aKeys = Object.keys(a).sort();
    const bKeys = Object.keys(b).sort();
    return deepEqual(aKeys, bKeys) && aKeys.every((key) => deepEqual(a[key], b[key]));
  }
  return false;
}

function readJsonFile(filePath, code, exitCode, label) {
  let bytes;
  try {
    bytes = readFileSync(filePath);
  } catch {
    fail(code, exitCode, `${label} is missing or unreadable: ${filePath}`);
  }
  try {
    return { bytes, value: JSON.parse(bytes.toString("utf8")) };
  } catch {
    fail(code, exitCode, `${label} is not valid JSON: ${filePath}`);
  }
}

function assertBinaryManifestFields(manifest, code, exitCode) {
  if (!isRecord(manifest)) {
    fail(code, exitCode, "binary manifest must be a JSON object");
  }
  if (manifest.schema !== "warsha-binary-manifest/v1") {
    fail(code, exitCode, "binary manifest schema mismatch");
  }
  if (manifest.source_commit !== SOURCE_COMMIT) {
    fail(code, exitCode, "binary manifest source_commit mismatch");
  }
  if (manifest.clean_worktree !== true) {
    fail(code, exitCode, "binary manifest clean_worktree must be true");
  }
  if (!isHex64(manifest.git_root_tree_sha256)) {
    fail(code, exitCode, "binary manifest git_root_tree_sha256 must be 64 hex chars");
  }
  if (manifest.build_command !== EXPECTED_BUILD_COMMAND) {
    fail(code, exitCode, "binary manifest build_command mismatch");
  }
  if (manifest.build_exit !== 0) {
    fail(code, exitCode, "binary manifest build_exit must be 0");
  }
  if (
    typeof manifest.build_timestamp_utc !== "string" ||
    Number.isNaN(Date.parse(manifest.build_timestamp_utc))
  ) {
    fail(code, exitCode, "binary manifest build_timestamp_utc must be a timestamp");
  }
  if (typeof manifest.build_log_path !== "string" || manifest.build_log_path.length === 0) {
    fail(code, exitCode, "binary manifest build_log_path must be a non-empty string");
  }
  if (!isHex64(manifest.build_log_sha256)) {
    fail(code, exitCode, "binary manifest build_log_sha256 must be 64 hex chars");
  }
  if (typeof manifest.binary_path !== "string" || manifest.binary_path.length === 0) {
    fail(code, exitCode, "binary manifest binary_path must be a non-empty string");
  }
  if (!isHex64(manifest.binary_sha256)) {
    fail(code, exitCode, "binary manifest binary_sha256 must be 64 hex chars");
  }
  if (manifest.fresh_baseline_ref !== SOURCE_COMMIT) {
    fail(code, exitCode, "binary manifest fresh_baseline_ref must equal the source commit");
  }
}

function resolveManifestRelative(manifestPath, candidate) {
  if (path.isAbsolute(candidate)) return candidate;
  const besideManifest = path.resolve(path.dirname(manifestPath), candidate);
  if (existsSync(besideManifest)) return besideManifest;
  const fromCwd = path.resolve(process.cwd(), candidate);
  if (existsSync(fromCwd)) return fromCwd;
  return besideManifest;
}

function checkBinaryManifestFile(manifestPath) {
  const code = "E_BINARY_PREREQUISITE";
  const { bytes, value: manifest } = readJsonFile(manifestPath, code, 2, "binary manifest");
  assertBinaryManifestFields(manifest, code, 2);

  const binaryPath = resolveManifestRelative(manifestPath, manifest.binary_path);
  let stat;
  try {
    stat = lstatSync(binaryPath);
  } catch {
    fail(code, 2, `binary is missing: ${binaryPath}`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    fail(code, 2, "binary must be a regular non-symlink file");
  }
  if ((stat.mode & 0o111) === 0) {
    fail(code, 2, "binary must be executable");
  }
  let binarySha;
  try {
    binarySha = sha256(readFileSync(binaryPath));
  } catch {
    fail(code, 2, `binary is unreadable: ${binaryPath}`);
  }
  if (binarySha !== manifest.binary_sha256) {
    fail(code, 2, "binary SHA256 does not match binary manifest");
  }

  const buildLogPath = resolveManifestRelative(manifestPath, manifest.build_log_path);
  let buildLogSha;
  try {
    buildLogSha = sha256(readFileSync(buildLogPath));
  } catch {
    fail(code, 2, `build log is missing or unreadable: ${buildLogPath}`);
  }
  if (buildLogSha !== manifest.build_log_sha256) {
    fail(code, 2, "build log SHA256 does not match binary manifest");
  }

  return {
    manifest,
    manifestSha256: sha256(bytes),
    binarySha256: binarySha,
    buildLogSha256: buildLogSha,
  };
}

function validateEmbeddedBinary(evidence) {
  const code = "E_BINARY_HASH";
  if (!isRecord(evidence.binary) || evidence.binary.path !== EXPECTED_BINARY_PATH) {
    fail(code, 1, `evidence binary path must be ${EXPECTED_BINARY_PATH}`);
  }
  if (!isHex64(evidence.binary.sha256)) {
    fail(code, 1, "evidence binary sha256 must be 64 hex chars");
  }
  if (!isRecord(evidence.binary_manifest)) {
    fail(code, 1, "evidence binary_manifest must be present");
  }
  if (evidence.binary_manifest.binary_path !== EXPECTED_BINARY_PATH) {
    fail(code, 1, "embedded binary manifest binary_path mismatch");
  }
  assertBinaryManifestFields(evidence.binary_manifest, code, 1);
  if (evidence.binary.sha256 !== evidence.binary_manifest.binary_sha256) {
    fail(code, 1, "evidence binary SHA256 does not match embedded binary manifest");
  }
}

function requireRawArtifact(evidence, name) {
  const artifact = evidence.raw_artifacts?.[name];
  if (!isRecord(artifact) || typeof artifact.text !== "string" || typeof artifact.sha256 !== "string") {
    fail("E_RAW_MISSING", 1, `raw artifact is missing: ${name}`);
  }
  return artifact;
}

function checkRawHashes(evidence) {
  for (const name of ["transcript", "spec_kit", "roster", "proxy_ledger"]) {
    const artifact = requireRawArtifact(evidence, name);
    if (sha256(artifact.text) !== artifact.sha256) {
      fail("E_RAW_HASH", 1, `raw artifact SHA256 mismatch: ${name}`);
    }
  }
}

function projectIds(value) {
  if (!Array.isArray(value)) return null;
  return value.map((item) => {
    if (typeof item === "string") return item;
    if (isRecord(item) && typeof item.id === "string") return item.id;
    return null;
  });
}

function checkIdentity(evidence, fixture) {
  const code = "E_IDENTITY";
  const projectId = evidence.project?.id;
  if (typeof projectId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(projectId)) {
    fail(code, 1, "evidence project.id must be a UUID");
  }
  if (!deepEqual(projectIds(evidence.projects_before), [])) {
    fail(code, 1, "projects_before must be exactly []");
  }
  if (!deepEqual(projectIds(evidence.projects_after_interview), [projectId])) {
    fail(code, 1, "projects_after_interview must contain exactly the created project");
  }
  if (!deepEqual(projectIds(evidence.projects_after_restart), [projectId])) {
    fail(code, 1, "projects_after_restart must contain exactly the created project");
  }
  if (evidence.project_after_restart?.id !== projectId) {
    fail(code, 1, "post-restart project record id mismatch");
  }
  if (
    evidence.interview?.project_id !== undefined &&
    evidence.interview.project_id !== projectId
  ) {
    fail(code, 1, "interview project_id mismatch");
  }
  for (const recordName of ["project", "project_after_restart"]) {
    const record = evidence[recordName];
    if (
      record?.name !== fixture.create_pending.name ||
      record?.description !== fixture.create_pending.description ||
      record?.language !== fixture.create_pending.language
    ) {
      fail(code, 1, `${recordName} does not match the frozen locale fixture`);
    }
  }
}

function checkRestart(evidence) {
  const code = "E_RESTART";
  const first = evidence.collector?.warshad1;
  const second = evidence.collector?.warshad2;
  if (!isRecord(first) || !isRecord(second)) {
    fail(code, 1, "collector warshad process proof is missing");
  }
  if (!Number.isInteger(first.pid) || first.pid <= 0 || !Number.isInteger(second.pid) || second.pid <= 0) {
    fail(code, 1, "warshad pid proof must contain positive integers");
  }
  if (first.pid === second.pid) {
    fail(code, 1, "warshad #1 and #2 must be distinct processes");
  }
  if (!Number.isFinite(first.starttime) || !Number.isFinite(second.starttime) || first.starttime <= 0 || second.starttime <= 0) {
    fail(code, 1, "warshad starttime proof must contain positive numbers");
  }
  if (first.starttime === second.starttime) {
    fail(code, 1, "warshad #1 and #2 must have distinct starttimes");
  }
  if (first.waitid_exit !== 0 || second.waitid_exit !== 0) {
    fail(code, 1, "both warshad processes must have recorded waitid exit 0");
  }
  if (first.exe_sha256 !== evidence.binary?.sha256 || second.exe_sha256 !== evidence.binary?.sha256) {
    fail(code, 1, "warshad exe SHA256 proof must match the evidence binary");
  }
}

function containsInOrder(text, parts) {
  let cursor = 0;
  for (const part of parts) {
    const found = text.indexOf(part, cursor);
    if (found < 0) return false;
    cursor = found + part.length;
  }
  return true;
}

function checkPersistence(evidence, fixture) {
  const code = "E_PERSISTENCE";
  if (evidence.interview?.seed_idea !== fixture.seed_idea) {
    fail(code, 1, "interview seed_idea must match the frozen fixture");
  }
  if (!deepEqual(evidence.interview?.answers, fixture.answers)) {
    fail(code, 1, "interview answers must exactly match the frozen locale fixture in topic order");
  }
  if (!containsInOrder(evidence.raw_artifacts.transcript.text, fixture.answers)) {
    fail(code, 1, "transcript raw artifact must contain each frozen answer in order");
  }
  if (evidence.interview?.staffing_status !== "proposed") {
    fail(code, 1, "staffing status must remain proposed");
  }
  if (!Number.isInteger(evidence.interview?.revision) || evidence.interview.revision <= 0) {
    fail(code, 1, "staffing revision must be a positive integer");
  }
  const pre = evidence.persistence?.pre;
  const post = evidence.persistence?.post;
  if (!isRecord(pre) || !isRecord(post)) {
    fail(code, 1, "persistence pre/post proof is missing");
  }
  if (pre.spec_kit_sha256 !== evidence.raw_artifacts.spec_kit.sha256 || post.spec_kit_sha256 !== evidence.raw_artifacts.spec_kit.sha256) {
    fail(code, 1, "SpecKit hash changed across restart or does not match raw artifact");
  }
  if (pre.roster_sha256 !== evidence.raw_artifacts.roster.sha256 || post.roster_sha256 !== evidence.raw_artifacts.roster.sha256) {
    fail(code, 1, "roster hash changed across restart or does not match raw artifact");
  }
  if (pre.revision !== evidence.interview.revision || post.revision !== evidence.interview.revision) {
    fail(code, 1, "staffing revision changed across restart");
  }
  if (evidence.checkpoint !== "awaiting_owner_staffing") {
    fail(code, 1, "evidence checkpoint must be awaiting_owner_staffing");
  }
}

function ledgerMethods(evidence) {
  const methods = [];
  if (Array.isArray(evidence.proxy_ledger_summary?.methods)) {
    methods.push(...evidence.proxy_ledger_summary.methods);
  }
  const text = evidence.raw_artifacts?.proxy_ledger?.text;
  if (typeof text === "string") {
    for (const line of text.split(/\r?\n/).filter((item) => item.trim().length > 0)) {
      try {
        const parsed = JSON.parse(line);
        if (typeof parsed.method === "string") methods.push(parsed.method);
      } catch {
        // The hash check above already bound this text; non-JSON lines are ignored here.
      }
    }
  }
  return methods;
}

function checkForbidden(evidence) {
  const code = "E_FORBIDDEN_MUTATION";
  for (const method of ledgerMethods(evidence)) {
    if (FORBIDDEN_METHODS.has(method) || method.startsWith("gates.")) {
      fail(code, 1, `forbidden method observed in proxy ledger: ${method}`);
    }
    if (!ALLOWED_METHODS.has(method)) {
      fail(code, 1, `method outside strict allowlist observed in proxy ledger: ${method}`);
    }
  }
}

function checkRuns(evidence) {
  const code = "E_RUNS_NONZERO";
  const runs = evidence.runs;
  if (!isRecord(runs)) {
    fail(code, 1, "runs proof is missing");
  }
  for (const key of ["before", "after_interview", "after_restart"]) {
    if (runs[key] !== undefined && (!Array.isArray(runs[key]) || runs[key].length !== 0)) {
      fail(code, 1, `runs.${key} must be exactly []`);
    }
  }
  if (!Array.isArray(runs.after_restart) || runs.after_restart.length !== 0) {
    fail(code, 1, "runs.after_restart must be exactly []");
  }
  if (runs.events_calls !== 0) {
    fail(code, 1, "runs.events calls must be zero");
  }
}

function isLoopbackDestination(destination) {
  return (
    destination === "127.0.0.1" ||
    destination === "::1" ||
    destination.startsWith("127.") ||
    destination === "localhost" ||
    destination === "loopback"
  );
}

function checkNetwork(evidence) {
  const code = "E_NETWORK";
  const preflight = evidence.preflight;
  if (!isRecord(preflight) || preflight.exit !== 0) {
    fail(code, 1, "preflight exit must be 0 in live evidence");
  }
  if (preflight.lo_up !== true || preflight.lo_addr !== "127.0.0.1/8") {
    fail(code, 1, "preflight must prove lo UP with only 127.0.0.1/8");
  }
  if (preflight.non_loopback_routes !== 0) {
    fail(code, 1, "preflight must prove zero non-loopback routes");
  }
  if (preflight.sys_bind !== false || preflight.host_home_mount !== false || preflight.run_private !== true) {
    fail(code, 1, "preflight mount isolation proof failed");
  }
  if (preflight.tools?.node !== true || preflight.tools?.git !== true) {
    fail(code, 1, "preflight must verify /usr/bin/node and /usr/bin/git");
  }
  const secrets = preflight.secrets;
  if (
    !isRecord(secrets) ||
    (secrets.secrets_bus_listed !== true && secrets.keyring_bus_listed !== true) ||
    (secrets.read_alias_ok !== true && secrets.secret_tool_roundtrip_ok !== true)
  ) {
    fail(code, 1, "preflight must prove a private unlocked Secret Service");
  }

  const socketAudit = evidence.collector?.socket_audit;
  if (
    !isRecord(socketAudit) ||
    socketAudit.harness_only_proxy !== true ||
    socketAudit.proxy_only_daemon !== true ||
    socketAudit.daemon_rpc_peers_only_proxy !== true
  ) {
    fail(code, 1, "collector socket audit must prove harness->proxy and proxy->daemon only");
  }

  const routes = evidence.collector?.network_routes;
  if (!Array.isArray(routes)) {
    fail(code, 1, "collector network_routes proof is missing");
  }
  for (const route of routes) {
    const destination = route?.destination;
    if (typeof destination !== "string" || !isLoopbackDestination(destination)) {
      fail(code, 1, `unauthorized network route observed: ${String(destination)}`);
    }
    if (route.gateway !== undefined && route.gateway !== null && route.gateway !== "" && !isLoopbackDestination(String(route.gateway))) {
      fail(code, 1, "unauthorized network gateway observed");
    }
  }
}

function checkSecrets(evidence) {
  const code = "E_SECRET";
  const scanned = [
    typeof evidence.logs_text === "string" ? evidence.logs_text : "",
    evidence.raw_artifacts?.transcript?.text ?? "",
    evidence.raw_artifacts?.spec_kit?.text ?? "",
    evidence.raw_artifacts?.proxy_ledger?.text ?? "",
  ].join("\n");
  const patterns = [
    /SYNTHETIC-TEST-TOKEN/,
    /Bearer\s+[A-Za-z0-9._~+\/-]{8,}/,
    /auth_token\s*[:=]\s*\S+/,
    /Authorization\s*[:=]\s*(Bearer\s+)?\S+/i,
    /unlock[_-]?password\s*[:=]\s*\S+/i,
  ];
  for (const pattern of patterns) {
    if (pattern.test(scanned)) {
      fail(code, 1, `secret-like material observed in evidence text: ${pattern.source}`);
    }
  }
}

function usageRequestsMatch(usage, expected) {
  if (!isRecord(usage)) return false;
  if (usage.subscription_window?.five_hour?.requests !== expected) return false;
  if (usage.subscription_window?.seven_day?.requests !== expected) return false;
  if (!Array.isArray(usage.by_time)) return false;
  const byTimeTotal = usage.by_time.reduce((sum, row) => sum + (Number.isInteger(row?.requests) ? row.requests : -1), 0);
  if (byTimeTotal !== expected) return false;
  if (!Array.isArray(usage.by_dimension)) return false;
  const secretaryRow = usage.by_dimension.find(
    (row) => row?.dimension === "agent_role" && row?.key === '"secretary"',
  );
  return secretaryRow?.requests === expected;
}

function checkCounters(evidence) {
  const code = "E_COUNTER_MISMATCH";
  const methods = Array.isArray(evidence.proxy_ledger_summary?.methods)
    ? evidence.proxy_ledger_summary.methods
    : ledgerMethods(evidence);
  const turns = methods.filter((method) => method === "interview.turn").length;
  const expected = turns + 1;
  if (turns !== 7 || expected !== 8) {
    fail(code, 1, "proxy ledger must contain exactly 7 interview.turn calls");
  }
  if (!usageRequestsMatch(evidence.usage, expected)) {
    fail(code, 1, "daemon usage counters do not reconcile with the proxy ledger");
  }
  if (!usageRequestsMatch(evidence.usage_after_restart, expected)) {
    fail(code, 1, "post-restart daemon usage counters do not reconcile with the proxy ledger");
  }
}

function validateEvidence(evidencePath) {
  const { value: evidence } = readJsonFile(evidencePath, "E_SCHEMA", 2, "evidence");
  if (!isRecord(evidence) || evidence.schema !== "warsha-secretary-evidence/v1") {
    fail("E_SCHEMA", 2, "evidence schema must be warsha-secretary-evidence/v1");
  }
  if (evidence.locale !== "en" && evidence.locale !== "ar") {
    fail("E_SCHEMA", 2, "evidence locale must be en or ar");
  }

  const fixturePath = path.join(fixturesDir, `${evidence.locale}.json`);
  const { value: fixture } = readJsonFile(fixturePath, "E_SCHEMA", 2, "locale fixture");
  const rolesFixturePath = path.join(fixturesDir, "roles-set.json");
  const rolesFixture = readJsonFile(rolesFixturePath, "E_SCHEMA", 2, "roles fixture");
  const implementationManifest = readJsonFile(
    implementationManifestPath,
    "E_SCHEMA",
    2,
    "implementation manifest",
  );
  const implementationManifestSha256 = sha256(implementationManifest.bytes);

  if (evidence.transport !== EXPECTED_TRANSPORT) {
    fail("E_TRANSPORT", 1, `evidence transport must be ${EXPECTED_TRANSPORT}`);
  }
  if (
    evidence.run_id !== RUN_ID ||
    evidence.source_commit !== SOURCE_COMMIT ||
    evidence.implementation_manifest_sha256 !== implementationManifestSha256 ||
    evidence.roles_set_sha256 !== sha256(rolesFixture.bytes)
  ) {
    fail("E_SOURCE", 1, "evidence source/run/implementation provenance mismatch");
  }

  validateEmbeddedBinary(evidence);
  checkRawHashes(evidence);
  checkIdentity(evidence, fixture);
  checkRestart(evidence);
  checkPersistence(evidence, fixture);
  checkForbidden(evidence);
  checkRuns(evidence);
  checkNetwork(evidence);
  checkSecrets(evidence);
  checkCounters(evidence);

  return { ok: true, locale: evidence.locale, run_id: evidence.run_id };
}

function main(argv) {
  if (argv[0] === "--check-binary-manifest") {
    if (typeof argv[1] !== "string" || argv[1].length === 0) {
      fail("E_BINARY_PREREQUISITE", 2, "usage: validate.mjs --check-binary-manifest <binary-manifest.json>");
    }
    const result = checkBinaryManifestFile(argv[1]);
    console.log(
      JSON.stringify({
        ok: true,
        gate: "P0_BINARY",
        source_commit: SOURCE_COMMIT,
        binary_sha256: result.binarySha256,
        binary_manifest_sha256: result.manifestSha256,
      }),
    );
    return 0;
  }

  if (argv.length !== 1) {
    fail("E_SCHEMA", 2, "usage: validate.mjs <evidence.json>");
  }
  const result = validateEvidence(argv[0]);
  console.log(JSON.stringify({ ok: true, ...result }));
  return 0;
}

try {
  process.exit(main(process.argv.slice(2)));
} catch (error) {
  if (error instanceof ValidationFailure) {
    console.error(`${error.code}: ${error.message}`);
    process.exit(error.exitCode);
  }
  console.error(`E_INTERNAL: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}
