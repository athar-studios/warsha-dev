#!/usr/bin/env node
/**
 * Bounded Playwright Chromium / Headless Shell / FFmpeg prerequisite helper.
 *
 * Node builtins only. No npm dependencies, no .bin wrappers, no browser launch,
 * no OS-wide egress sandbox claims, no automatic retries, no destructive rollback.
 */

import childProcess from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const EXPECTED_PLAN_SHA256 =
  '4d26a69a963181bd25b6a2d718bc285ca2b9e81e70e7b012d47c6f78b3b1bfa0';
export const EXPECTED_ORIGINAL_PINS_SHA256 =
  '3d7b30bfc6c8770008be4aa16c4e2cef3c112d9b5e8630e28b057ab6132b82fc';
export const EXPECTED_NODE_PATH = '/usr/bin/node';
export const EXPECTED_PYTHON_PATH = '/usr/bin/python3';
export const EXPECTED_CACHE_ROOT = '/home/moe/.cache/ms-playwright';

export const FORBIDDEN_BIN_EXCLUSIONS = [
  '@playwright/test/node_modules/.bin/playwright',
  'playwright1.49.1/node_modules/.bin/playwright-core',
];

export const FORBIDDEN_ENV_KEYS = [
  'NODE_OPTIONS',
  'NODE_EXTRA_CA_CERTS',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'http_proxy',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy',
  'PLAYWRIGHT_DOWNLOAD_HOST',
  'PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT',
  'PLAYWRIGHT_BROWSERS_PATH',
  'PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'PYTHONPATH',
  'PYTHONHOME',
  'PYTHONSTARTUP',
];

export const PLAN_BUDGET_MAXIMA = Object.freeze({
  network_body_bytes_total: 2147483648,
  network_body_bytes_per_archive: 536870912,
  max_entry_uncompressed_bytes: 536870912,
  max_staged_extracted_bytes: 3221225472,
  max_staged_total_bytes: 6442450944,
  max_new_cache_bytes: 3221225472,
  max_evidence_bytes_excluding_staging: 67108864,
  min_free_disk_bytes_before: 12884901888,
  max_zip_entries_per_archive: 100000,
  max_zip_entries_total: 200000,
  max_download_attempts_total: 6,
  max_attempts_per_archive: 1,
  max_http_redirects_per_archive: 3,
  manual_retries: 0,
  cli_invocations_per_version: 1,
  concurrency: 1,
  socket_idle_timeout_seconds: 30,
  per_archive_seconds: 300,
  aggregate_fetch_seconds: 1800,
  aggregate_extract_seconds: 360,
  total_active_seconds: 2400,
  cleanup_grace_seconds: 30,
});

export class HelperError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'HelperError';
    this.code = code;
    this.details = details;
  }
}

function utcNowIso() {
  return new Date().toISOString();
}

function requireRegularNonSymlink(filePath, label) {
  let st;
  try {
    st = fs.lstatSync(filePath);
  } catch (err) {
    throw new HelperError('MISSING_FILE', `${label} missing: ${filePath}`, { cause: err.code });
  }
  if (st.isSymbolicLink()) {
    throw new HelperError('SYMLINK_REJECTED', `${label} must not be a symlink: ${filePath}`);
  }
  if (!st.isFile()) {
    throw new HelperError('NOT_REGULAR_FILE', `${label} must be a regular file: ${filePath}`);
  }
  return st;
}

export function sha256File(filePath, label = 'file') {
  const st = requireRegularNonSymlink(filePath, label);
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  const buf = Buffer.allocUnsafe(65536);
  let bytes = 0;
  try {
    while (true) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      hash.update(buf.subarray(0, n));
      bytes += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  return { sha256: hash.digest('hex'), bytes, mode: st.mode & 0o777 };
}

function readJsonRegular(filePath, label) {
  requireRegularNonSymlink(filePath, label);
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  const chunks = [];
  const buf = Buffer.allocUnsafe(65536);
  try {
    while (true) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
  } finally {
    fs.closeSync(fd);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (err) {
    throw new HelperError('INVALID_JSON', `Failed to parse ${label}: ${err.message}`);
  }
}

function atomicWriteJson(filePath, data) {
  const parent = path.dirname(path.resolve(filePath));
  const pst = fs.lstatSync(parent);
  if (pst.isSymbolicLink() || !pst.isDirectory()) {
    throw new HelperError('INVALID_PARENT_DIR', `Parent must be a real directory: ${parent}`);
  }
  const payload = Buffer.from(`${JSON.stringify(data, null, 2)}\n`, 'utf8');
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  const fd = fs.openSync(
    tmpPath,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
    0o644
  );
  try {
    let off = 0;
    while (off < payload.length) {
      off += fs.writeSync(fd, payload, off, payload.length - off);
    }
    fs.fsyncSync(fd);
  } catch (err) {
    fs.closeSync(fd);
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore unlink error
    }
    throw err;
  }
  fs.closeSync(fd);
  fs.renameSync(tmpPath, filePath);
}

function ensureRealDir(dirPath, mode = 0o755) {
  try {
    const st = fs.lstatSync(dirPath);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new HelperError('INVALID_DIR', `Path exists and is not a real directory: ${dirPath}`);
    }
    return st;
  } catch (err) {
    if (err instanceof HelperError) throw err;
    if (err.code !== 'ENOENT') throw err;
    fs.mkdirSync(dirPath, { recursive: true, mode });
    return fs.lstatSync(dirPath);
  }
}

function isDirEmpty(dirPath) {
  const entries = fs.readdirSync(dirPath);
  return entries.length === 0;
}

function findNearestExistingAncestor(targetPath) {
  let cur = path.resolve(targetPath);
  while (true) {
    try {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) {
        throw new HelperError('SYMLINK_ANCESTOR', `Cache ancestor must not be a symlink: ${cur}`);
      }
      return { path: cur, stat: st };
    } catch (err) {
      if (err instanceof HelperError) throw err;
      if (err.code !== 'ENOENT') throw err;
      const parent = path.dirname(cur);
      if (parent === cur) {
        throw new HelperError('MISSING_ANCESTOR', `No existing ancestor for ${targetPath}`);
      }
      cur = parent;
    }
  }
}

export function validateEnvironment(env = process.env, execPath = process.execPath, execArgv = process.execArgv, overrides = null) {
  const realExec = fs.realpathSync(execPath);
  if (realExec !== EXPECTED_NODE_PATH && !overrides?.allowCustomNodePath) {
    throw new HelperError(
      'INVALID_NODE_BINARY',
      `Must run via ${EXPECTED_NODE_PATH}, got ${execPath} (realpath ${realExec})`
    );
  }

  for (const key of FORBIDDEN_ENV_KEYS) {
    if (Object.prototype.hasOwnProperty.call(env, key) && env[key] !== undefined && env[key] !== '') {
      throw new HelperError('FORBIDDEN_ENV_VAR', `Forbidden environment variable set: ${key}`);
    }
  }

  for (const arg of execArgv) {
    if (
      arg === '-r' ||
      arg === '--require' ||
      arg.startsWith('--require=') ||
      arg === '--import' ||
      arg.startsWith('--import=') ||
      arg === '--loader' ||
      arg.startsWith('--loader=') ||
      arg === '--experimental-loader' ||
      arg.startsWith('--experimental-loader=')
    ) {
      throw new HelperError('FORBIDDEN_EXEC_ARGV', `Forbidden Node preload/loader execArgv: ${arg}`);
    }
  }

  const pathVar = env.PATH || '';
  if (!pathVar) {
    throw new HelperError('EMPTY_PATH', 'PATH must be explicitly set to clean system directories');
  }
  for (const seg of pathVar.split(':')) {
    if (!seg.startsWith('/') || seg.includes('node_modules') || seg.includes('.bin')) {
      throw new HelperError('UNSAFE_PATH_ENTRY', `Unsafe PATH segment rejected: ${seg}`);
    }
  }
}

export function resolveBudget(inputs) {
  const raw = inputs?.budget && typeof inputs.budget === 'object' ? inputs.budget : {};
  const resolved = {};
  for (const [key, maxVal] of Object.entries(PLAN_BUDGET_MAXIMA)) {
    const val = raw[key] !== undefined ? raw[key] : maxVal;
    if (typeof val !== 'number' || !Number.isFinite(val) || val > maxVal) {
      throw new HelperError('BUDGET_EXCEEDS_PLAN', `Budget ${key}=${val} exceeds plan maximum ${maxVal}`);
    }
    if (key === 'manual_retries' ? val !== 0 : val <= 0) {
      throw new HelperError('INVALID_BUDGET_VALUE', `Budget ${key}=${val} is invalid`);
    }
    resolved[key] = val;
  }
  return resolved;
}

export function validateStrictHttpsUrl(rawUrl, options = {}) {
  const allowLoopbackPorts = Boolean(options.allowLoopbackPorts);
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || /\s/.test(rawUrl)) {
    throw new HelperError('INVALID_URL', `Invalid URL string: ${String(rawUrl)}`);
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (err) {
    throw new HelperError('INVALID_URL', `Unparseable URL ${rawUrl}: ${err.message}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new HelperError('NON_HTTPS_URL', `Only https: URLs are permitted, got ${parsed.protocol}`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new HelperError('URL_USERINFO_FORBIDDEN', `URL userinfo is forbidden: ${rawUrl}`);
  }
  if (parsed.hash !== '') {
    throw new HelperError('URL_FRAGMENT_FORBIDDEN', `URL fragment is forbidden: ${rawUrl}`);
  }
  if (!allowLoopbackPorts) {
    if (parsed.port !== '' && parsed.port !== '443') {
      throw new HelperError('NON_443_PORT_FORBIDDEN', `Only default HTTPS port 443 is permitted, got ${parsed.port}`);
    }
  } else {
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      throw new HelperError('TEST_NON_LOOPBACK_FORBIDDEN', `Test loopback override forbids non-loopback host: ${parsed.hostname}`);
    }
  }
  if (parsed.href !== rawUrl) {
    throw new HelperError('URL_CANONICAL_MISMATCH', `URL must be canonical byte-equal (${rawUrl} !== ${parsed.href})`);
  }
  return parsed;
}

function assertNotForbiddenBinPath(p, label) {
  const normalized = String(p || '');
  if (normalized.includes('/.bin/') || normalized.endsWith('/.bin')) {
    throw new HelperError('FORBIDDEN_BIN_WRAPPER', `${label} resolves through forbidden .bin directory: ${normalized}`);
  }
  for (const excl of FORBIDDEN_BIN_EXCLUSIONS) {
    if (normalized.includes(excl)) {
      throw new HelperError('FORBIDDEN_BIN_WRAPPER', `${label} matches excluded wrapper ${excl}: ${normalized}`);
    }
  }
}

export function verifyPinnedFile(spec, label) {
  if (!spec || typeof spec !== 'object' || typeof spec.path !== 'string' || typeof spec.sha256 !== 'string') {
    throw new HelperError('INVALID_PIN_SPEC', `Missing path/sha256 pin for ${label}`);
  }
  if (!path.isAbsolute(spec.path)) {
    throw new HelperError('NON_ABSOLUTE_PIN_PATH', `${label} path must be absolute: ${spec.path}`);
  }
  const actual = sha256File(spec.path, label);
  if (actual.sha256 !== spec.sha256) {
    throw new HelperError(
      'PIN_DRIFT',
      `SHA256 pin drift for ${label} (${spec.path}): expected ${spec.sha256}, got ${actual.sha256}`
    );
  }
  return actual;
}

export function validateDispatchInputs(inputsPath, overrides = null) {
  const absInputsPath = path.resolve(inputsPath);
  const inputsHash = sha256File(absInputsPath, 'dispatch-inputs.json');
  const inputs = readJsonRegular(absInputsPath, 'dispatch-inputs.json');

  if (inputs.schema !== 'warsha-chromium-prereq-dispatch/v1') {
    throw new HelperError('INVALID_INPUTS_SCHEMA', `Unexpected dispatch-inputs schema: ${inputs.schema}`);
  }

  // Reject any attempt to embed test overrides inside dispatch-inputs.json
  for (const forbiddenKey of ['testOverrides', 'allowLoopbackPorts', 'tlsCaPem', 'allowInsecureTls', 'allowNon443']) {
    if (Object.prototype.hasOwnProperty.call(inputs, forbiddenKey)) {
      throw new HelperError('FORBIDDEN_INPUT_KEY', `Forbidden key ${forbiddenKey} in dispatch-inputs.json`);
    }
  }

  const budget = resolveBudget(inputs);

  // Reviewer trust acceptance & unresolved RRES boundary
  const trust = inputs.trustAcceptance;
  if (
    !trust ||
    trust.acceptedByReviewer !== true ||
    trust.tlsObservedProvenanceOnly !== true ||
    trust.applicationAdmittedByteCapSemanticsAccepted !== true ||
    trust.publisherChecksumExpectedSha256 !== null ||
    trust.publisherChecksumExpectedBytes !== null
  ) {
    throw new HelperError(
      'MISSING_TRUST_ACCEPTANCE',
      'dispatch-inputs.json must explicitly accept TLS-observed provenance and application-admitted byte caps with null publisher checksums'
    );
  }

  if (!inputs.visibility || inputs.visibility.status !== 'RRES_UNRESOLVED_NOT_AUTHORIZED') {
    throw new HelperError(
      'RRES_VISIBILITY_MISMATCH',
      'visibility.status must remain RRES_UNRESOLVED_NOT_AUTHORIZED'
    );
  }

  // Plan & original-pins verification
  verifyPinnedFile(inputs.plan, 'PLAN.v3.json');
  if (!overrides?.allowNonStandardPlanAndPins && inputs.plan.sha256 !== EXPECTED_PLAN_SHA256) {
    throw new HelperError('PLAN_SHA256_MISMATCH', `Plan SHA256 must match frozen PLAN.v3.json (${EXPECTED_PLAN_SHA256})`);
  }
  const plan = readJsonRegular(inputs.plan.path, 'PLAN.v3.json');

  verifyPinnedFile(inputs.originalPins, 'original-pins.json');
  if (!overrides?.allowNonStandardPlanAndPins && inputs.originalPins.sha256 !== EXPECTED_ORIGINAL_PINS_SHA256) {
    throw new HelperError('ORIGINAL_PINS_SHA256_MISMATCH', `original-pins.json SHA256 mismatch`);
  }
  const originalPins = readJsonRegular(inputs.originalPins.path, 'original-pins.json');

  // Runtime binaries & helpers
  const rt = inputs.runtime;
  if (!rt || !rt.node || !rt.python || !rt.helpers) {
    throw new HelperError('INVALID_RUNTIME_PINS', 'Missing runtime.node, runtime.python, or runtime.helpers');
  }
  if (rt.node.path !== EXPECTED_NODE_PATH && !overrides?.allowCustomNodePath) {
    throw new HelperError('INVALID_NODE_PATH_PIN', `runtime.node.path must be ${EXPECTED_NODE_PATH}`);
  }
  verifyPinnedFile(rt.node, 'node');
  if (!overrides?.allowNonStandardPlanAndPins && originalPins?.node?.sha256 && rt.node.sha256 !== originalPins.node.sha256) {
    throw new HelperError('PIN_DRIFT', 'runtime.node.sha256 differs from original-pins.json');
  }

  if (rt.python.path !== EXPECTED_PYTHON_PATH) {
    throw new HelperError('INVALID_PYTHON_PATH_PIN', `runtime.python.path must be ${EXPECTED_PYTHON_PATH}`);
  }
  const realPython = fs.realpathSync(rt.python.path);
  if (!realPython.startsWith('/usr/bin/python3')) {
    throw new HelperError('INVALID_PYTHON_REALPATH', `Unexpected realpath for python3: ${realPython}`);
  }
  if (rt.python.realpath && realPython !== rt.python.realpath) {
    throw new HelperError('PIN_DRIFT', `python3 realpath drifted: expected ${rt.python.realpath}, got ${realPython}`);
  }
  verifyPinnedFile({ path: realPython, sha256: rt.python.sha256 }, 'python3');
  if (!Array.isArray(rt.python.args) || rt.python.args.join(' ') !== '-I -S') {
    throw new HelperError('INVALID_PYTHON_ARGS', 'runtime.python.args must be ["-I", "-S"]');
  }

  const requireClosurePins = !overrides?.allowNonStandardPlanAndPins || overrides?.requireClosurePins !== false;
  const sha256HexRe = /^[0-9a-f]{64}$/;
  if (rt.pythonClosure === undefined || rt.pythonClosure === null) {
    if (requireClosurePins) {
      throw new HelperError('MISSING_PYTHON_CLOSURE', 'runtime.pythonClosure is required in production mode');
    }
  } else if (Array.isArray(rt.pythonClosure)) {
    if (rt.pythonClosure.length === 0) {
      throw new HelperError('EMPTY_PYTHON_CLOSURE', 'runtime.pythonClosure must not be empty');
    }
    for (const item of rt.pythonClosure) {
      if (!item || typeof item !== 'object' || typeof item.path !== 'string' || typeof item.sha256 !== 'string' || !sha256HexRe.test(item.sha256)) {
        throw new HelperError('INVALID_PYTHON_CLOSURE', 'runtime.pythonClosure array entries must contain path and 64-hex sha256');
      }
      verifyPinnedFile({ path: item.path, sha256: item.sha256 }, `pythonClosure:${item.path}`);
    }
  } else if (typeof rt.pythonClosure === 'object') {
    const entries = Object.entries(rt.pythonClosure);
    if (entries.length === 0) {
      throw new HelperError('EMPTY_PYTHON_CLOSURE', 'runtime.pythonClosure must not be empty');
    }
    for (const [modPath, modSha] of entries) {
      if (typeof modSha !== 'string' || !sha256HexRe.test(modSha)) {
        throw new HelperError('INVALID_PYTHON_CLOSURE', `runtime.pythonClosure[${modPath}] must be a 64-hex sha256`);
      }
      verifyPinnedFile({ path: modPath, sha256: modSha }, `pythonClosure:${modPath}`);
    }
  } else {
    throw new HelperError('INVALID_PYTHON_CLOSURE', 'runtime.pythonClosure must be a non-empty object map or array');
  }

  const requiredHelpers = ['cachePrereqMjs', 'extractBoundedPy', 'renameNoreplaceC', 'renameNoreplace'];
  for (const hKey of requiredHelpers) {
    verifyPinnedFile(rt.helpers[hKey], `helper:${hKey}`);
  }
  if (path.resolve(rt.helpers.cachePrereqMjs.path) !== __filename) {
    throw new HelperError('HELPER_PATH_MISMATCH', `cachePrereqMjs must point to executing ${__filename}`);
  }

  // Playwright sets & packageClosure verification
  if (!Array.isArray(inputs.playwrightSets) || inputs.playwrightSets.length === 0) {
    throw new HelperError('MISSING_PLAYWRIGHT_SETS', 'playwrightSets must be non-empty');
  }
  if (!overrides?.allowNonStandardPlanAndPins && inputs.playwrightSets.length !== (originalPins.sets || []).length) {
    throw new HelperError(
      'PLAYWRIGHT_SETS_COUNT_MISMATCH',
      `Expected ${(originalPins.sets || []).length} playwrightSets, got ${inputs.playwrightSets.length}`
    );
  }
  const origSetsByVersion = new Map((originalPins.sets || []).map((s) => [s.version, s]));
  for (const pSet of inputs.playwrightSets) {
    assertNotForbiddenBinPath(pSet.cli, `playwrightSet(${pSet.version}).cli`);
    const origSet = origSetsByVersion.get(pSet.version);
    if (!origSet) {
      throw new HelperError('UNKNOWN_PLAYWRIGHT_VERSION', `Version ${pSet.version} missing from original-pins.json`);
    }
    if (pSet.cli !== origSet.cli) {
      throw new HelperError('CLI_PATH_DRIFT', `CLI path mismatch for ${pSet.version}: ${pSet.cli} vs ${origSet.cli}`);
    }
    const cliReal = fs.realpathSync(pSet.cli);
    assertNotForbiddenBinPath(cliReal, `playwrightSet(${pSet.version}).cliReal`);
    verifyPinnedFile({ path: pSet.cli, sha256: pSet.cliSha256 }, `cli:${pSet.version}`);
    if (pSet.cliSha256 !== origSet.cliSha256) {
      throw new HelperError('PIN_DRIFT', `CLI SHA256 mismatch with original-pins for ${pSet.version}`);
    }
    verifyPinnedFile({ path: pSet.browsersJsonPath, sha256: pSet.browsersJsonSha256 }, `browsers.json:${pSet.version}`);
    if (origSet.browsersJson?.sha256 && pSet.browsersJsonSha256 !== origSet.browsersJson.sha256) {
      throw new HelperError('PIN_DRIFT', `browsers.json SHA256 mismatch with original-pins for ${pSet.version}`);
    }
    if (requireClosurePins) {
      if (typeof pSet.expectedDryRunSha256 !== 'string' || !sha256HexRe.test(pSet.expectedDryRunSha256)) {
        throw new HelperError(
          'MISSING_EXPECTED_DRY_RUN_SHA256',
          `playwrightSets[${pSet.version}].expectedDryRunSha256 must be a 64-hex SHA256`
        );
      }
    }
    // Verify entire original-pins packageClosure (regular files, bytes, SHA256)
    for (const pkg of origSet.packageClosure || []) {
      for (const [relFile, meta] of Object.entries(pkg.files || {})) {
        const absFile = path.join(pkg.root, relFile);
        assertNotForbiddenBinPath(absFile, `packageClosure:${pkg.name}`);
        const actual = sha256File(absFile, `closure:${pkg.name}/${relFile}`);
        if (actual.bytes !== meta.bytes || actual.sha256 !== meta.sha256) {
          throw new HelperError(
            'PACKAGE_CLOSURE_DRIFT',
            `Pinned Playwright file drifted: ${absFile} (expected ${meta.sha256}/${meta.bytes}, got ${actual.sha256}/${actual.bytes})`
          );
        }
      }
    }
  }

  // Cache root & staging dir
  const cacheRoot = overrides?.cacheRootOverride
    ? path.resolve(overrides.cacheRootOverride)
    : EXPECTED_CACHE_ROOT;
  if (!overrides?.cacheRootOverride && inputs.cacheRoot && path.resolve(inputs.cacheRoot) !== EXPECTED_CACHE_ROOT) {
    throw new HelperError('INVALID_CACHE_ROOT', `cacheRoot must be ${EXPECTED_CACHE_ROOT}`);
  }
  if (typeof inputs.stagingDir !== 'string' || !path.isAbsolute(inputs.stagingDir)) {
    throw new HelperError('INVALID_STAGING_DIR', 'stagingDir must be an absolute path');
  }
  const stagingDir = path.resolve(inputs.stagingDir);
  if (stagingDir === cacheRoot || stagingDir.startsWith(`${cacheRoot}${path.sep}`)) {
    throw new HelperError('STAGING_INSIDE_CACHE', `stagingDir must not be inside cacheRoot: ${stagingDir}`);
  }

  // Targets & exact URL allowlist + pre-approved redirects
  if (!Array.isArray(inputs.targets) || inputs.targets.length === 0) {
    throw new HelperError('MISSING_TARGETS', 'inputs.targets must be non-empty');
  }
  if (!overrides?.allowNonStandardPlanAndPins && inputs.targets.length !== 6) {
    throw new HelperError('TARGET_COUNT_MISMATCH', `Expected 6 targets, got ${inputs.targets.length}`);
  }

  const planTargets = Array.isArray(plan.targets) ? plan.targets : [];
  const planTargetMap = new Map(
    planTargets.map((t) => [`${t.version}:${t.name}:${t.revision}`, t])
  );

  const normalizedTargets = inputs.targets.map((t) => {
    const key = `${t.version}:${t.name}:${t.revision}`;
    const pTarget = planTargetMap.get(key);
    if (!pTarget) {
      throw new HelperError('UNKNOWN_TARGET', `Target ${key} not found in PLAN.v3.json`);
    }
    const expectedDest = overrides?.cacheRootOverride
      ? path.join(cacheRoot, path.basename(pTarget.destination))
      : pTarget.destination;
    const actualDest = overrides?.cacheRootOverride
      ? path.join(cacheRoot, path.basename(t.destination || pTarget.destination))
      : t.destination;
    if (actualDest !== expectedDest) {
      throw new HelperError('TARGET_DEST_MISMATCH', `Destination mismatch for ${key}: ${actualDest} vs ${expectedDest}`);
    }

    validateStrictHttpsUrl(t.selectedUrl, { allowLoopbackPorts: Boolean(overrides?.allowLoopbackPorts) });
    if (!Array.isArray(pTarget.urls) || !pTarget.urls.includes(t.selectedUrl)) {
      throw new HelperError(
        'UNAPPROVED_SELECTED_URL',
        `selectedUrl for ${key} is not in PLAN.v3.json candidate list: ${t.selectedUrl}`
      );
    }

    const preApprovedRedirects = Array.isArray(t.preApprovedRedirects) ? t.preApprovedRedirects : [];
    for (const redir of preApprovedRedirects) {
      validateStrictHttpsUrl(redir, { allowLoopbackPorts: Boolean(overrides?.allowLoopbackPorts) });
    }

    const allowedRedirects = new Set([...pTarget.urls, ...preApprovedRedirects]);
    return {
      ...t,
      id: t.id || key,
      destBase: path.basename(expectedDest),
      destination: expectedDest,
      candidateUrls: [...pTarget.urls],
      preApprovedRedirects,
      allowedRedirects,
    };
  });

  return {
    inputsPath: absInputsPath,
    inputsSha256: inputsHash.sha256,
    inputs,
    plan,
    originalPins,
    budget,
    runtime: rt,
    cacheRoot,
    stagingDir,
    targets: normalizedTargets,
  };
}

function ledgerPathFor(evidenceDir) {
  return path.join(path.resolve(evidenceDir), 'counters.json');
}

function loadOrInitLedger(evidenceDir) {
  const lp = ledgerPathFor(evidenceDir);
  try {
    return readJsonRegular(lp, 'counters.json');
  } catch (err) {
    if (err instanceof HelperError && err.code === 'MISSING_FILE') {
      return {
        schema: 'warsha-chromium-prereq-ledger/v1',
        createdAt: utcNowIso(),
        updatedAt: utcNowIso(),
        activeSecondsTotal: 0,
        aggregateFetchSeconds: 0,
        aggregateExtractSeconds: 0,
        networkBodyBytesTotal: 0,
        downloadAttemptsTotal: 0,
        attemptsPerTarget: {},
        cliInvocationsPerVersion: {},
        zipEntriesTotal: 0,
        stagedExtractedBytes: 0,
        stagedTotalBytes: 0,
        targets: {},
      };
    }
    throw err;
  }
}

function saveLedger(evidenceDir, ledger) {
  ledger.updatedAt = utcNowIso();
  atomicWriteJson(ledgerPathFor(evidenceDir), ledger);
}

function assertWatchdogsRemaining(priorRunActiveSeconds, budget, runStartMs) {
  const currentRunElapsedSeconds = (Date.now() - runStartMs) / 1000;
  if (Number(priorRunActiveSeconds || 0) + currentRunElapsedSeconds > budget.total_active_seconds) {
    throw new HelperError(
      'OUTER_WATCHDOG_EXHAUSTED',
      `Shared outer watchdog (${budget.total_active_seconds}s) exhausted`
    );
  }
}

function verifySameFilesystemAndHeadroom(stagingDir, cacheRoot, budget) {
  const stStage = fs.lstatSync(stagingDir);
  const cacheAncestor = findNearestExistingAncestor(cacheRoot);
  if (stStage.dev !== cacheAncestor.stat.dev) {
    throw new HelperError(
      'CROSS_FILESYSTEM_REJECTED',
      `Staging dev (${stStage.dev}) differs from cache ancestor ${cacheAncestor.path} dev (${cacheAncestor.stat.dev})`
    );
  }
  const statfsStage = fs.statfsSync(stagingDir);
  const freeBytes = Number(statfsStage.bsize) * Number(statfsStage.bavail);
  if (freeBytes < budget.min_free_disk_bytes_before) {
    throw new HelperError(
      'INSUFFICIENT_DISK_SPACE',
      `Free bytes (${freeBytes}) below minimum (${budget.min_free_disk_bytes_before})`
    );
  }
  return {
    stageDev: stStage.dev,
    cacheAncestorPath: cacheAncestor.path,
    cacheAncestorDev: cacheAncestor.stat.dev,
    freeBytes,
  };
}

function captureAndVerifyCacheAbsence(cacheRoot, targets) {
  const existingNonTargetEntries = [];
  let cacheRootExists = false;
  try {
    const rootSt = fs.lstatSync(cacheRoot);
    if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) {
      throw new HelperError('CACHE_ROOT_NOT_DIR', `cacheRoot exists and is not a real directory: ${cacheRoot}`);
    }
    cacheRootExists = true;
    const targetNames = new Set(targets.map((t) => t.destBase));
    for (const entry of fs.readdirSync(cacheRoot)) {
      const full = path.join(cacheRoot, entry);
      const est = fs.lstatSync(full);
      if (targetNames.has(entry)) {
        throw new HelperError('TARGET_ALREADY_EXISTS', `Target cache entry already exists: ${full}`);
      }
      existingNonTargetEntries.push({
        name: entry,
        type: est.isSymbolicLink() ? 'symlink' : est.isDirectory() ? 'dir' : est.isFile() ? 'file' : 'other',
        mode: est.mode & 0o777,
      });
    }
  } catch (err) {
    if (err instanceof HelperError) throw err;
    if (err.code !== 'ENOENT') throw err;
  }

  for (const t of targets) {
    try {
      fs.lstatSync(t.destination);
      throw new HelperError('TARGET_ALREADY_EXISTS', `Target destination already exists: ${t.destination}`);
    } catch (err) {
      if (err instanceof HelperError) throw err;
      if (err.code !== 'ENOENT') throw err;
    }
  }

  return {
    capturedAt: utcNowIso(),
    cacheRoot,
    cacheRootExists,
    targetsAbsent: true,
    existingNonTargetEntries: existingNonTargetEntries.sort((a, b) => a.name.localeCompare(b.name)),
  };
}

function testRenameNoreplaceCapability(renameBin, evidenceDir) {
  const probeDir = path.join(evidenceDir, `noreplace-probe-${process.pid}-${Date.now()}`);
  fs.mkdirSync(probeDir, { mode: 0o700 });
  const srcA = path.join(probeDir, 'src-a');
  const existing = path.join(probeDir, 'existing');
  const destOk = path.join(probeDir, 'dest-ok');
  try {
    fs.mkdirSync(srcA, { mode: 0o755 });
    fs.mkdirSync(existing, { mode: 0o755 });
    // 1. Real EEXIST collision test
    const collisionRes = childProcess.spawnSync(renameBin, [srcA, existing], {
      env: {},
      encoding: 'utf8',
    });
    if (collisionRes.status === 0 || !String(collisionRes.stderr || '').includes('EEXIST')) {
      throw new HelperError(
        'NOREPLACE_COLLISION_FAILED',
        `rename-noreplace failed to reject collision with EEXIST: status=${collisionRes.status} stderr=${collisionRes.stderr}`
      );
    }
    // 2. Non-colliding atomic promotion test
    const okRes = childProcess.spawnSync(renameBin, [srcA, destOk], {
      env: {},
      encoding: 'utf8',
    });
    if (okRes.status !== 0 || !fs.existsSync(destOk) || fs.existsSync(srcA)) {
      throw new HelperError(
        'NOREPLACE_MOVE_FAILED',
        `rename-noreplace failed on clean destination: status=${okRes.status} stderr=${okRes.stderr}`
      );
    }
    return { ok: true, eexistVerified: true, cleanMoveVerified: true };
  } finally {
    // Cleanup ONLY own preflight probe dir inside evidenceDir
    fs.rmSync(probeDir, { recursive: true, force: true });
  }
}

function runDryRunCheck(ctx, ledger, overrides = null) {
  const home = overrides?.homeDirOverride || process.env.HOME || '/home/moe';
  const cleanEnv = { HOME: home, PATH: '/usr/bin:/bin' };
  const results = [];

  for (const pSet of ctx.inputs.playwrightSets) {
    const used = Number(ledger.cliInvocationsPerVersion?.[pSet.version] || 0);
    if (used >= ctx.budget.cli_invocations_per_version) {
      throw new HelperError(
        'CLI_INVOCATION_BUDGET_EXCEEDED',
        `CLI dry-run invocation budget (${ctx.budget.cli_invocations_per_version}) already used for ${pSet.version}`
      );
    }
    assertNotForbiddenBinPath(pSet.cli, `dry-run:${pSet.version}`);
    ledger.cliInvocationsPerVersion = ledger.cliInvocationsPerVersion || {};
    ledger.cliInvocationsPerVersion[pSet.version] = used + 1;

    const proc = childProcess.spawnSync(
      ctx.runtime.node.path,
      [pSet.cli, 'install', '--dry-run', 'chromium'],
      {
        env: cleanEnv,
        encoding: 'utf8',
        timeout: 30000,
      }
    );
    if (proc.error) {
      throw new HelperError('CLI_DRY_RUN_ERROR', `Failed running CLI dry-run for ${pSet.version}: ${proc.error.message}`);
    }
    if (proc.status !== 0) {
      throw new HelperError(
        'CLI_DRY_RUN_NONZERO',
        `CLI dry-run for ${pSet.version} exited ${proc.status}: ${proc.stderr}`
      );
    }
    const stdoutSha256 = crypto.createHash('sha256').update(proc.stdout || '', 'utf8').digest('hex');
    const requireDryRunPin = !overrides?.allowNonStandardPlanAndPins || overrides?.requireClosurePins !== false;
    if (requireDryRunPin && !pSet.expectedDryRunSha256) {
      throw new HelperError(
        'MISSING_EXPECTED_DRY_RUN_SHA256',
        `playwrightSets[${pSet.version}].expectedDryRunSha256 is required`
      );
    }
    if (pSet.expectedDryRunSha256 && stdoutSha256 !== pSet.expectedDryRunSha256) {
      throw new HelperError(
        'CLI_DRY_RUN_DRIFT',
        `Dry-run stdout SHA256 drift for ${pSet.version}: expected ${pSet.expectedDryRunSha256}, got ${stdoutSha256}`
      );
    }
    results.push({
      version: pSet.version,
      cli: pSet.cli,
      command: `${ctx.runtime.node.path} ${pSet.cli} install --dry-run chromium`,
      stdoutSha256,
      bytes: Buffer.byteLength(proc.stdout || '', 'utf8'),
    });
  }
  return results;
}

export async function runPreflight({ inputsPath, evidenceDir }, overrides = null) {
  const runStartMs = Date.now();
  validateEnvironment(process.env, process.execPath, process.execArgv, overrides);

  const absEvidence = path.resolve(evidenceDir);
  ensureRealDir(absEvidence, 0o755);

  const ctx = validateDispatchInputs(inputsPath, overrides);
  const ledger = loadOrInitLedger(absEvidence);
  const priorRunActiveSeconds = Number(ledger.activeSecondsTotal || 0);
  assertWatchdogsRemaining(priorRunActiveSeconds, ctx.budget, runStartMs);

  // Verify Python -I -S works with extract-bounded.py
  const pyCheck = childProcess.spawnSync(
    ctx.runtime.python.path,
    ['-I', '-S', ctx.runtime.helpers.extractBoundedPy.path, '--help'],
    { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 15000 }
  );
  if (pyCheck.status !== 0) {
    throw new HelperError('PYTHON_PREFLIGHT_FAILED', `Python -I -S extract-bounded.py --help failed: ${pyCheck.stderr}`);
  }

  // Ensure stagingDir exists (or create fresh 0700) and is empty
  ensureRealDir(ctx.stagingDir, 0o700);
  if (!isDirEmpty(ctx.stagingDir)) {
    throw new HelperError('STAGING_NOT_EMPTY', `Staging directory must start empty: ${ctx.stagingDir}`);
  }

  const fsInfo = verifySameFilesystemAndHeadroom(ctx.stagingDir, ctx.cacheRoot, ctx.budget);
  const cacheInventory = captureAndVerifyCacheAbsence(ctx.cacheRoot, ctx.targets);
  atomicWriteJson(path.join(absEvidence, 'preexisting-cache-inventory.json'), cacheInventory);

  const noreplaceCheck = testRenameNoreplaceCapability(ctx.runtime.helpers.renameNoreplace.path, absEvidence);
  const dryRuns = runDryRunCheck(ctx, ledger, overrides);

  const elapsedSec = (Date.now() - runStartMs) / 1000;
  ledger.activeSecondsTotal = Number((priorRunActiveSeconds + elapsedSec).toFixed(6));
  saveLedger(absEvidence, ledger);

  const receipt = {
    schema: 'warsha-chromium-prereq-preflight/v1',
    ok: true,
    completedAt: utcNowIso(),
    inputsPath: ctx.inputsPath,
    inputsSha256: ctx.inputsSha256,
    planSha256: ctx.inputs.plan.sha256,
    originalPinsSha256: ctx.inputs.originalPins.sha256,
    cacheRoot: ctx.cacheRoot,
    stagingDir: ctx.stagingDir,
    filesystem: fsInfo,
    cacheInventory,
    noreplaceCheck,
    dryRuns,
    visibilityStatus: 'RRES_UNRESOLVED_NOT_AUTHORIZED',
    trustAcceptance: ctx.inputs.trustAcceptance,
    elapsedSeconds: elapsedSec,
  };
  atomicWriteJson(path.join(absEvidence, 'preflight.json'), receipt);
  return receipt;
}

export async function boundedHttpsFetch({
  initialUrl,
  allowedRedirects,
  archivePath,
  budget,
  ledger,
  saveLedgerFn,
  targetRemainingArchiveBytes = budget.network_body_bytes_per_archive,
  allowLoopbackPorts = false,
  tlsCaPem = null,
  nowMs = () => Date.now(),
  onAbortCleanup = null,
}) {
  validateStrictHttpsUrl(initialUrl, { allowLoopbackPorts });
  const maxRedirects = budget.max_http_redirects_per_archive;
  const idleTimeoutMs = Math.round(budget.socket_idle_timeout_seconds * 1000);
  const perArchiveDeadlineMs = Math.round(budget.per_archive_seconds * 1000);
  const fetchStartMs = nowMs();

  let currentUrl = initialUrl;
  let archiveBytesAdmitted = 0;
  const hops = [];

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const elapsedMs = nowMs() - fetchStartMs;
    const elapsedSec = elapsedMs / 1000;
    const remArchiveMs = perArchiveDeadlineMs - elapsedMs;
    const remAggFetchMs = (budget.aggregate_fetch_seconds - (Number(ledger.aggregateFetchSeconds || 0) + elapsedSec)) * 1000;
    const remActiveMs = (budget.total_active_seconds - (Number(ledger.activeSecondsTotal || 0) + elapsedSec)) * 1000;
    const chainTimeoutMs = Math.floor(Math.min(remArchiveMs, remAggFetchMs, remActiveMs));
    if (chainTimeoutMs <= 0) {
      throw new HelperError('FETCH_DEADLINE_EXCEEDED', 'Archive/aggregate/outer wall deadline exceeded before request', { hops });
    }

    const result = await new Promise((resolve, reject) => {
      let settled = false;
      let req = null;
      let resRef = null;
      let outFd = null;
      let chainTimer = null;

      const finishErr = (err) => {
        if (settled) return;
        settled = true;
        if (chainTimer) clearTimeout(chainTimer);
        if (outFd !== null) {
          try {
            fs.closeSync(outFd);
          } catch {
            // ignore
          }
          outFd = null;
        }
        try {
          resRef?.destroy();
        } catch {
          // ignore
        }
        try {
          req?.destroy();
        } catch {
          // ignore
        }
        if (onAbortCleanup) {
          try {
            onAbortCleanup();
          } catch {
            // ignore
          }
        }
        saveLedgerFn();
        reject(err);
      };

      const finishOk = (val) => {
        if (settled) return;
        settled = true;
        if (chainTimer) clearTimeout(chainTimer);
        saveLedgerFn();
        resolve(val);
      };

      const parsed = validateStrictHttpsUrl(currentUrl, { allowLoopbackPorts });
      const reqOpts = {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        agent: false,
        rejectUnauthorized: true,
        headers: {
          'Accept-Encoding': 'identity',
          'User-Agent': 'warsha-chromium-prereq/1.0',
        },
      };
      if (tlsCaPem) {
        reqOpts.ca = tlsCaPem;
      }

      req = https.request(reqOpts, (res) => {
        resRef = res;
        const contentEncoding = res.headers['content-encoding'];
        if (contentEncoding !== undefined) {
          const normalizedCe = String(contentEncoding).trim().toLowerCase();
          if (normalizedCe !== '' && normalizedCe !== 'identity') {
            res.destroy();
            return finishErr(
              new HelperError(
                'COMPRESSED_CONTENT_ENCODING_REJECTED',
                `Compressed Content-Encoding rejected: ${contentEncoding}`,
                { hops }
              )
            );
          }
        }

        const status = res.statusCode || 0;

        // Handle redirects
        if ([301, 302, 303, 307, 308].includes(status)) {
          const locHeader = res.headers.location;
          res.destroy(); // Never fetch redirect response body
          if (typeof locHeader !== 'string' || locHeader.trim() === '') {
            hops.push({ hop, url: currentUrl, statusCode: status, location: null, decision: 'MISSING_LOCATION' });
            return finishErr(new HelperError('MISSING_REDIRECT_LOCATION', `Redirect ${status} missing Location`, { hops }));
          }
          let resolvedNext;
          try {
            const nextObj = new URL(locHeader, currentUrl);
            validateStrictHttpsUrl(nextObj.href, { allowLoopbackPorts });
            resolvedNext = nextObj.href;
          } catch (err) {
            hops.push({ hop, url: currentUrl, statusCode: status, location: locHeader, decision: 'INVALID_REDIRECT_URL' });
            return finishErr(
              new HelperError('INVALID_REDIRECT_URL', `Rejected redirect URL ${locHeader}: ${err.message}`, { hops })
            );
          }

          if (!allowedRedirects.has(resolvedNext)) {
            hops.push({
              hop,
              url: currentUrl,
              statusCode: status,
              location: locHeader,
              resolvedUrl: resolvedNext,
              decision: 'UNKNOWN_REDIRECT_REJECTED',
            });
            return finishErr(
              new HelperError('UNKNOWN_REDIRECT_REJECTED', `Redirect target not in pre-approved allowlist: ${resolvedNext}`, {
                hops,
              })
            );
          }

          if (hop >= maxRedirects) {
            hops.push({
              hop,
              url: currentUrl,
              statusCode: status,
              location: locHeader,
              resolvedUrl: resolvedNext,
              decision: 'TOO_MANY_REDIRECTS',
            });
            return finishErr(
              new HelperError('TOO_MANY_REDIRECTS', `Exceeded max ${maxRedirects} HTTP redirects`, { hops })
            );
          }

          hops.push({
            hop,
            url: currentUrl,
            statusCode: status,
            location: locHeader,
            resolvedUrl: resolvedNext,
            decision: 'APPROVED',
          });
          return finishOk({ redirectTo: resolvedNext });
        }

        // Parse Content-Length strictly
        const rawCl = res.headers['content-length'];
        let declaredContentLength = null;
        if (rawCl !== undefined) {
          if (Array.isArray(rawCl) || !/^\d+$/.test(String(rawCl).trim())) {
            res.destroy();
            return finishErr(
              new HelperError('INVALID_CONTENT_LENGTH', `Malformed Content-Length header: ${String(rawCl)}`, { hops })
            );
          }
          declaredContentLength = Number(String(rawCl).trim());
          if (!Number.isSafeInteger(declaredContentLength) || declaredContentLength < 0) {
            res.destroy();
            return finishErr(
              new HelperError('INVALID_CONTENT_LENGTH', `Unsafe Content-Length header: ${rawCl}`, { hops })
            );
          }
        }

        // Non-200 response: enforce Content-Length and per-chunk persistent budget BEFORE accepting error body
        if (status !== 200) {
          if (declaredContentLength !== null) {
            if (
              archiveBytesAdmitted + declaredContentLength > targetRemainingArchiveBytes ||
              Number(ledger.networkBodyBytesTotal || 0) + declaredContentLength > budget.network_body_bytes_total
            ) {
              res.destroy();
              return finishErr(
                new HelperError(
                  'ERROR_BODY_CAP_EXCEEDED',
                  `HTTP ${status} declared Content-Length ${declaredContentLength} exceeds remaining byte budget`,
                  { hops, statusCode: status }
                )
              );
            }
          }

          const snippetChunks = [];
          let snippetBytes = 0;
          res.on('data', (chunk) => {
            if (settled) return;
            if (
              archiveBytesAdmitted + chunk.length > targetRemainingArchiveBytes ||
              Number(ledger.networkBodyBytesTotal || 0) + chunk.length > budget.network_body_bytes_total
            ) {
              return finishErr(
                new HelperError(
                  'ERROR_BODY_CAP_EXCEEDED',
                  `HTTP ${status} error response body exceeded remaining byte budget`,
                  { hops, statusCode: status, archiveBytesAdmitted }
                )
              );
            }
            archiveBytesAdmitted += chunk.length;
            ledger.networkBodyBytesTotal = Number(ledger.networkBodyBytesTotal || 0) + chunk.length;
            if (snippetBytes < 2048) {
              const take = chunk.subarray(0, Math.min(chunk.length, 2048 - snippetBytes));
              snippetChunks.push(take);
              snippetBytes += take.length;
            }
          });
          res.on('end', () => {
            const snippet = Buffer.concat(snippetChunks).toString('utf8').replace(/\s+/g, ' ').slice(0, 512);
            finishErr(
              new HelperError('HTTP_ERROR_STATUS', `HTTP ${status} from ${currentUrl}`, {
                hops,
                statusCode: status,
                admittedBytes: archiveBytesAdmitted,
                bodySnippet: snippet,
              })
            );
          });
          res.on('error', (err) => {
            finishErr(new HelperError('HTTP_STREAM_ERROR', `Error stream failed: ${err.message}`, { hops }));
          });
          return;
        }

        // HTTP 200 OK: pre-accept Content-Length check against per-archive, network total, and staged total caps
        if (declaredContentLength !== null) {
          if (
            archiveBytesAdmitted + declaredContentLength > targetRemainingArchiveBytes ||
            Number(ledger.networkBodyBytesTotal || 0) + declaredContentLength > budget.network_body_bytes_total ||
            Number(ledger.stagedTotalBytes || 0) + declaredContentLength > budget.max_staged_total_bytes
          ) {
            res.destroy();
            return finishErr(
              new HelperError(
                'CONTENT_LENGTH_CAP_EXCEEDED',
                `Declared Content-Length ${declaredContentLength} exceeds remaining byte budget`,
                { hops, declaredContentLength }
              )
            );
          }
        }

        try {
          outFd = fs.openSync(
            archivePath,
            fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
            0o600
          );
        } catch (err) {
          res.destroy();
          return finishErr(new HelperError('ARCHIVE_OPEN_FAILED', `Failed creating archive ${archivePath}: ${err.message}`));
        }

        const hash = crypto.createHash('sha256');
        let responseBytes = 0;

        res.on('data', (chunk) => {
          if (settled) return;
          if (
            archiveBytesAdmitted + chunk.length > targetRemainingArchiveBytes ||
            Number(ledger.networkBodyBytesTotal || 0) + chunk.length > budget.network_body_bytes_total ||
            Number(ledger.stagedTotalBytes || 0) + chunk.length > budget.max_staged_total_bytes
          ) {
            return finishErr(
              new HelperError(
                'ARCHIVE_BODY_CAP_EXCEEDED',
                `Incoming chunk (${chunk.length}B) exceeds remaining per-archive/aggregate byte cap`,
                { hops, archiveBytesAdmitted, responseBytes }
              )
            );
          }

          archiveBytesAdmitted += chunk.length;
          responseBytes += chunk.length;
          ledger.networkBodyBytesTotal = Number(ledger.networkBodyBytesTotal || 0) + chunk.length;
          ledger.stagedTotalBytes = Number(ledger.stagedTotalBytes || 0) + chunk.length;
          hash.update(chunk);

          try {
            let off = 0;
            while (off < chunk.length) {
              off += fs.writeSync(outFd, chunk, off, chunk.length - off);
            }
          } catch (err) {
            return finishErr(new HelperError('ARCHIVE_WRITE_FAILED', `Disk write failed: ${err.message}`, { hops }));
          }
        });

        res.on('end', () => {
          if (settled) return;
          if (!res.complete) {
            return finishErr(
              new HelperError('INCOMPLETE_TRANSFER', `Stream ended prematurely before EOF on ${currentUrl}`, {
                hops,
                responseBytes,
              })
            );
          }
          if (declaredContentLength !== null && responseBytes !== declaredContentLength) {
            return finishErr(
              new HelperError(
                'CONTENT_LENGTH_MISMATCH',
                `EOF received bytes (${responseBytes}) != declared Content-Length (${declaredContentLength})`,
                { hops, responseBytes, declaredContentLength }
              )
            );
          }
          try {
            fs.fsyncSync(outFd);
            fs.closeSync(outFd);
            outFd = null;
          } catch (err) {
            return finishErr(new HelperError('ARCHIVE_CLOSE_FAILED', `Failed syncing archive: ${err.message}`, { hops }));
          }
          finishOk({
            done: true,
            finalUrl: currentUrl,
            bytesWritten: responseBytes,
            archiveBytesAdmitted,
            observedSha256: hash.digest('hex'),
            declaredContentLength,
            hops,
            provenanceOnly: true,
            publisherChecksumVerified: false,
          });
        });

        res.on('error', (err) => {
          finishErr(new HelperError('RESPONSE_STREAM_ERROR', `Response error: ${err.message}`, { hops }));
        });
      });

      req.setTimeout(idleTimeoutMs, () => {
        finishErr(new HelperError('SOCKET_IDLE_TIMEOUT', `Socket idle timeout (${budget.socket_idle_timeout_seconds}s) exceeded`, { hops }));
      });

      chainTimer = setTimeout(() => {
        finishErr(new HelperError('ARCHIVE_CHAIN_TIMEOUT', `Per-archive/watchdog deadline exceeded`, { hops }));
      }, chainTimeoutMs);

      req.on('error', (err) => {
        finishErr(new HelperError('HTTPS_REQUEST_ERROR', `HTTPS request failed: ${err.message}`, { hops }));
      });

      req.end();
    });

    if (result.done) {
      return result;
    }
    currentUrl = result.redirectTo;
  }

  throw new HelperError('TOO_MANY_REDIRECTS', `Exceeded maximum redirect hops (${maxRedirects})`, { hops });
}

function assertEvidenceBudget(evidenceDir, stagingDir, budget) {
  let total = 0;
  const absStage = path.resolve(stagingDir);
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (full === absStage || full.startsWith(`${absStage}${path.sep}`)) continue;
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        total += st.size;
      }
    }
  }
  walk(path.resolve(evidenceDir));
  if (total > budget.max_evidence_bytes_excluding_staging) {
    throw new HelperError(
      'EVIDENCE_BUDGET_EXCEEDED',
      `Evidence size (${total}B) exceeds budget (${budget.max_evidence_bytes_excluding_staging}B)`
    );
  }
  return total;
}

export async function runFetchExtract({ inputsPath, evidenceDir }, overrides = null) {
  const runStartMs = Date.now();
  validateEnvironment(process.env, process.execPath, process.execArgv, overrides);

  const absEvidence = path.resolve(evidenceDir);
  const preflightPath = path.join(absEvidence, 'preflight.json');
  const preflight = readJsonRegular(preflightPath, 'preflight.json');

  const ctx = validateDispatchInputs(inputsPath, overrides);
  if (preflight.inputsSha256 !== ctx.inputsSha256) {
    throw new HelperError('INPUTS_DRIFT_SINCE_PREFLIGHT', 'dispatch-inputs.json hash changed since preflight');
  }

  const ledger = loadOrInitLedger(absEvidence);
  const priorRunActiveSeconds = Number(ledger.activeSecondsTotal || 0);
  assertWatchdogsRemaining(priorRunActiveSeconds, ctx.budget, runStartMs);

  // Stage must start empty
  ensureRealDir(ctx.stagingDir, 0o700);
  if (!isDirEmpty(ctx.stagingDir)) {
    throw new HelperError('STAGING_NOT_EMPTY', `Staging directory must start empty before fetch-extract: ${ctx.stagingDir}`);
  }
  const archivesDir = path.join(ctx.stagingDir, 'archives');
  const extractedDir = path.join(ctx.stagingDir, 'extracted');
  fs.mkdirSync(archivesDir, { mode: 0o700 });
  fs.mkdirSync(extractedDir, { mode: 0o700 });

  verifySameFilesystemAndHeadroom(ctx.stagingDir, ctx.cacheRoot, ctx.budget);
  captureAndVerifyCacheAbsence(ctx.cacheRoot, ctx.targets);

  const targetResults = [];

  for (const target of ctx.targets) {
    assertWatchdogsRemaining(priorRunActiveSeconds, ctx.budget, runStartMs);

    const prevAttempts = Number(ledger.attemptsPerTarget?.[target.id] || 0);
    if (prevAttempts >= ctx.budget.max_attempts_per_archive) {
      throw new HelperError(
        'ARCHIVE_ATTEMPT_LIMIT_EXCEEDED',
        `No auto-retry permitted: target ${target.id} already attempted (${prevAttempts}/${ctx.budget.max_attempts_per_archive})`
      );
    }
    if (Number(ledger.downloadAttemptsTotal || 0) >= ctx.budget.max_download_attempts_total) {
      throw new HelperError(
        'TOTAL_ATTEMPTS_LIMIT_EXCEEDED',
        `Total download attempt limit (${ctx.budget.max_download_attempts_total}) reached`
      );
    }

    // Persist attempt counter BEFORE opening any network socket (prevents auto-retry after failure)
    ledger.downloadAttemptsTotal = Number(ledger.downloadAttemptsTotal || 0) + 1;
    ledger.attemptsPerTarget = ledger.attemptsPerTarget || {};
    ledger.attemptsPerTarget[target.id] = prevAttempts + 1;
    ledger.targets = ledger.targets || {};
    ledger.targets[target.id] = {
      status: 'fetching',
      selectedUrl: target.selectedUrl,
      destination: target.destination,
      startedAt: utcNowIso(),
      observedSha256: null,
      provenanceOnly: true,
      publisherChecksumVerified: false,
    };
    saveLedger(absEvidence, ledger);

    const archivePath = path.join(archivesDir, `${target.destBase}.zip`);
    const stageDest = path.join(extractedDir, target.destBase);
    const manifestPath = path.join(absEvidence, `extract-${target.destBase}.manifest.json`);

    const fetchStart = Date.now();
    let fetchRes;
    try {
      fetchRes = await boundedHttpsFetch({
        initialUrl: target.selectedUrl,
        allowedRedirects: target.allowedRedirects,
        archivePath,
        budget: ctx.budget,
        ledger,
        saveLedgerFn: () => saveLedger(absEvidence, ledger),
        allowLoopbackPorts: Boolean(overrides?.allowLoopbackPorts),
        tlsCaPem: overrides?.tlsCaPem || null,
      });
    } catch (err) {
      const fetchElapsed = (Date.now() - fetchStart) / 1000;
      ledger.aggregateFetchSeconds = Number((Number(ledger.aggregateFetchSeconds || 0) + fetchElapsed).toFixed(6));
      ledger.activeSecondsTotal = Number((Number(ledger.activeSecondsTotal || 0) + fetchElapsed).toFixed(6));
      ledger.targets[target.id] = {
        ...ledger.targets[target.id],
        status: 'incomplete_fetch_failed',
        failedAt: utcNowIso(),
        errorCode: err.code || 'FETCH_FAILED',
        errorMessage: err.message,
        hops: err.details?.hops || [],
        observedSha256: null,
      };
      saveLedger(absEvidence, ledger);
      throw err;
    }

    const fetchElapsed = (Date.now() - fetchStart) / 1000;
    ledger.aggregateFetchSeconds = Number((Number(ledger.aggregateFetchSeconds || 0) + fetchElapsed).toFixed(6));
    ledger.activeSecondsTotal = Number((Number(ledger.activeSecondsTotal || 0) + fetchElapsed).toFixed(6));
    ledger.targets[target.id] = {
      ...ledger.targets[target.id],
      status: 'fetched',
      archivePath,
      finalUrl: fetchRes.finalUrl,
      hops: fetchRes.hops,
      archiveBytes: fetchRes.bytesWritten,
      observedSha256: fetchRes.observedSha256,
      provenanceOnly: true,
      publisherChecksumVerified: false,
      fetchedAt: utcNowIso(),
    };
    saveLedger(absEvidence, ledger);

    // Offline bounded extraction via /usr/bin/python3 -I -S
    const remExtractMs = Math.floor(
      Math.min(
        ctx.budget.aggregate_extract_seconds - Number(ledger.aggregateExtractSeconds || 0),
        ctx.budget.total_active_seconds - Number(ledger.activeSecondsTotal || 0)
      ) * 1000
    );
    if (remExtractMs <= 0) {
      throw new HelperError('EXTRACT_DEADLINE_EXHAUSTED', 'Remaining extraction/outer watchdog exhausted');
    }

    const pyRes = childProcess.spawnSync(
      ctx.runtime.python.path,
      [
        '-I',
        '-S',
        ctx.runtime.helpers.extractBoundedPy.path,
        '--archive',
        archivePath,
        '--dest',
        stageDest,
        '--ledger',
        ledgerPathFor(absEvidence),
        '--inputs',
        ctx.inputsPath,
        '--target',
        target.id,
        '--manifest',
        manifestPath,
      ],
      {
        env: { PATH: '/usr/bin:/bin' },
        encoding: 'utf8',
        timeout: remExtractMs,
        killSignal: 'SIGKILL',
      }
    );

    // Reload ledger updated by Python
    const updatedLedger = loadOrInitLedger(absEvidence);
    Object.assign(ledger, updatedLedger);

    if (pyRes.error || pyRes.status !== 0) {
      ledger.targets[target.id] = {
        ...ledger.targets[target.id],
        status: 'extract_failed',
        failedAt: utcNowIso(),
        extractStdout: pyRes.stdout,
        extractStderr: pyRes.stderr,
      };
      saveLedger(absEvidence, ledger);
      throw new HelperError(
        'EXTRACTION_FAILED',
        `Bounded extraction failed for ${target.id}: ${pyRes.error ? pyRes.error.message : pyRes.stderr}`
      );
    }

    ledger.targets[target.id] = {
      ...ledger.targets[target.id],
      status: 'extracted',
      stageDest,
      manifestPath,
      extractedAt: utcNowIso(),
    };
    saveLedger(absEvidence, ledger);
    targetResults.push(ledger.targets[target.id]);
  }

  assertEvidenceBudget(absEvidence, ctx.stagingDir, ctx.budget);

  const summary = {
    schema: 'warsha-chromium-prereq-fetch-extract/v1',
    ok: true,
    completedAt: utcNowIso(),
    targets: targetResults,
    ledgerSnapshot: {
      networkBodyBytesTotal: ledger.networkBodyBytesTotal,
      stagedExtractedBytes: ledger.stagedExtractedBytes,
      stagedTotalBytes: ledger.stagedTotalBytes,
      zipEntriesTotal: ledger.zipEntriesTotal,
      downloadAttemptsTotal: ledger.downloadAttemptsTotal,
      aggregateFetchSeconds: ledger.aggregateFetchSeconds,
      aggregateExtractSeconds: ledger.aggregateExtractSeconds,
      activeSecondsTotal: ledger.activeSecondsTotal,
    },
    visibilityStatus: 'RRES_UNRESOLVED_NOT_AUTHORIZED',
    publisherChecksumVerified: false,
  };
  atomicWriteJson(path.join(absEvidence, 'fetch-extract.json'), summary);
  return summary;
}

function walkRegularDistributionTree(rootDir) {
  const rootSt = fs.lstatSync(rootDir);
  if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) {
    throw new HelperError('INVALID_STAGED_DIR', `Staged dir must be real directory: ${rootDir}`);
  }
  const files = {};
  let totalBytes = 0;

  function recurse(curDir, relPrefix) {
    const entries = fs.readdirSync(curDir).sort();
    for (const name of entries) {
      const full = path.join(curDir, name);
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        throw new HelperError('SYMLINK_IN_STAGED_DIST', `Symlink forbidden in distribution: ${full}`);
      }
      if (st.isDirectory()) {
        if ((st.mode & 0o7777) !== 0o755) {
          throw new HelperError('INVALID_DIR_MODE', `Directory mode must be 0755 on ${full}`);
        }
        recurse(full, rel);
      } else if (st.isFile()) {
        const mode = st.mode & 0o7777;
        if (mode !== 0o755 && mode !== 0o644) {
          throw new HelperError('INVALID_FILE_MODE', `Disallowed file mode 0o${mode.toString(8)} on ${full}`);
        }
        const hashed = sha256File(full, `staged:${rel}`);
        files[rel] = { sha256: hashed.sha256, bytes: hashed.bytes, mode };
        totalBytes += hashed.bytes;
      } else {
        throw new HelperError('SPECIAL_FILE_IN_STAGED_DIST', `Special file forbidden in distribution: ${full}`);
      }
    }
  }

  recurse(rootDir, '');
  return { files, totalBytes };
}

export async function runVerifyPromote({ inputsPath, evidenceDir }, overrides = null) {
  const runStartMs = Date.now();
  validateEnvironment(process.env, process.execPath, process.execArgv, overrides);

  const absEvidence = path.resolve(evidenceDir);
  const ctx = validateDispatchInputs(inputsPath, overrides);
  const preflight = readJsonRegular(path.join(absEvidence, 'preflight.json'), 'preflight.json');
  const fetchExtract = readJsonRegular(path.join(absEvidence, 'fetch-extract.json'), 'fetch-extract.json');
  const preInventory = readJsonRegular(
    path.join(absEvidence, 'preexisting-cache-inventory.json'),
    'preexisting-cache-inventory.json'
  );

  if (preflight.inputsSha256 !== ctx.inputsSha256) {
    throw new HelperError('INPUTS_DRIFT', 'dispatch-inputs.json drifted since preflight');
  }
  if (!fetchExtract.ok) {
    throw new HelperError('FETCH_EXTRACT_NOT_OK', 'fetch-extract did not complete cleanly');
  }

  const ledger = loadOrInitLedger(absEvidence);
  const priorRunActiveSeconds = Number(ledger.activeSecondsTotal || 0);
  assertWatchdogsRemaining(priorRunActiveSeconds, ctx.budget, runStartMs);

  // Check caps
  if (
    ledger.networkBodyBytesTotal > ctx.budget.network_body_bytes_total ||
    ledger.stagedExtractedBytes > ctx.budget.max_staged_extracted_bytes ||
    ledger.stagedTotalBytes > ctx.budget.max_staged_total_bytes ||
    ledger.zipEntriesTotal > ctx.budget.max_zip_entries_total
  ) {
    throw new HelperError('BUDGET_CAP_EXCEEDED', 'Persistent counters exceed plan budget');
  }

  // Re-verify pre-existing cache absence and unchanged non-target entries
  const currentInventory = captureAndVerifyCacheAbsence(ctx.cacheRoot, ctx.targets);
  if (
    JSON.stringify(currentInventory.existingNonTargetEntries) !==
    JSON.stringify(preInventory.existingNonTargetEntries)
  ) {
    throw new HelperError('PREEXISTING_CACHE_MODIFIED', 'Pre-existing non-target cache entries changed before promotion');
  }

  verifySameFilesystemAndHeadroom(ctx.stagingDir, ctx.cacheRoot, ctx.budget);

  // Independently verify every staged extracted distribution
  const verifiedDists = [];
  let totalNewCacheBytes = 0;

  for (const target of ctx.targets) {
    const tLedger = ledger.targets?.[target.id];
    if (!tLedger || tLedger.status !== 'extracted') {
      throw new HelperError('TARGET_NOT_EXTRACTED', `Target ${target.id} is not in extracted state`);
    }
    const manifest = readJsonRegular(tLedger.manifestPath, `manifest:${target.id}`);
    const tree = walkRegularDistributionTree(tLedger.stageDest);

    // Verify INSTALLATION_COMPLETE provenance marker
    const markerMeta = tree.files['INSTALLATION_COMPLETE'];
    if (!markerMeta) {
      throw new HelperError('MISSING_INSTALLATION_COMPLETE', `Missing INSTALLATION_COMPLETE in ${tLedger.stageDest}`);
    }
    const markerJson = readJsonRegular(
      path.join(tLedger.stageDest, 'INSTALLATION_COMPLETE'),
      `INSTALLATION_COMPLETE:${target.id}`
    );
    if (
      markerJson.provenance !== 'helper_bounded_offline_extraction' ||
      markerJson.publisherChecksumVerified !== false ||
      markerJson.browserLaunchTested !== false
    ) {
      throw new HelperError('INVALID_MARKER_PROVENANCE', `Invalid INSTALLATION_COMPLETE provenance for ${target.id}`);
    }

    // Verify manifest file hashes match independent walk AND no extra unmanifested files exist
    const manifestFiles = manifest.files || [];
    const expectedPaths = new Set(['INSTALLATION_COMPLETE']);
    for (const mf of manifestFiles) {
      expectedPaths.add(mf.path);
      const walked = tree.files[mf.path];
      if (!walked || walked.sha256 !== mf.sha256 || walked.bytes !== mf.bytes) {
        throw new HelperError('STAGED_HASH_MISMATCH', `Staged file ${mf.path} drifted from extraction manifest`);
      }
    }
    for (const walkedPath of Object.keys(tree.files)) {
      if (!expectedPaths.has(walkedPath)) {
        throw new HelperError(
          'UNMANIFESTED_STAGED_FILE',
          `Extra unmanifested file found in staged distribution ${tLedger.stageDest}: ${walkedPath}`
        );
      }
    }
    if (Object.keys(tree.files).length !== expectedPaths.size) {
      throw new HelperError(
        'STAGED_FILE_COUNT_MISMATCH',
        `Staged file count (${Object.keys(tree.files).length}) != expected (${expectedPaths.size}) in ${tLedger.stageDest}`
      );
    }

    // Verify required executables exist with mode 0755
    for (const reqExec of manifest.requiredExecutables || []) {
      const execMeta = tree.files[reqExec];
      if (!execMeta || execMeta.mode !== 0o755) {
        throw new HelperError('MISSING_OR_NONEXEC_BINARY', `Required executable ${reqExec} missing or not 0755`);
      }
    }

    totalNewCacheBytes += tree.totalBytes;
    verifiedDists.push({
      targetId: target.id,
      stageDest: tLedger.stageDest,
      destination: target.destination,
      totalBytes: tree.totalBytes,
      fileCount: Object.keys(tree.files).length,
      files: tree.files,
      archiveObservedSha256: tLedger.observedSha256,
    });
  }

  if (totalNewCacheBytes > ctx.budget.max_new_cache_bytes) {
    throw new HelperError(
      'NEW_CACHE_BYTES_EXCEEDED',
      `Total new cache bytes (${totalNewCacheBytes}) exceed max_new_cache_bytes (${ctx.budget.max_new_cache_bytes})`
    );
  }

  // Ensure cacheRoot exists right before atomic NOREPLACE promotions
  ensureRealDir(ctx.cacheRoot, 0o755);

  const receiptsPath = path.join(absEvidence, 'promotion-receipts.json');
  const receipts = [];
  const promotedPaths = [];
  const renameBin = ctx.runtime.helpers.renameNoreplace.path;

  for (const dist of verifiedDists) {
    assertWatchdogsRemaining(priorRunActiveSeconds, ctx.budget, runStartMs);

    const res = childProcess.spawnSync(renameBin, [dist.stageDest, dist.destination], {
      env: {},
      encoding: 'utf8',
    });

    const receipt = {
      targetId: dist.targetId,
      from: dist.stageDest,
      to: dist.destination,
      attemptedAt: utcNowIso(),
      exitCode: res.status,
      ok: res.status === 0,
      stderr: res.stderr ? res.stderr.trim() : '',
    };
    receipts.push(receipt);
    atomicWriteJson(receiptsPath, { receipts, partialPromotion: false });

    if (res.status !== 0) {
      // Partial promotion: DO NOT move/remove newly promoted directories! Quarantine logically as NOT_READY.
      const partialState = {
        schema: 'warsha-chromium-prereq-verdict/v1',
        status: 'NOT_READY',
        hostCacheReady: false,
        partialPromotion: true,
        atomicMultiDirectorySuccess: false,
        promotedPaths: [...promotedPaths],
        failedTarget: dist.targetId,
        failureReason: receipt.stderr || `rename-noreplace exited ${res.status}`,
        rresVisibilityStatus: 'RRES_UNRESOLVED_NOT_AUTHORIZED',
        publisherChecksumVerified: false,
        provenanceTrust: 'TLS_OBSERVED_PROVENANCE_ONLY',
        browserLaunchTested: false,
        dependenciesValidated: false,
        quarantineAction: 'LOGICAL_NOT_READY_NO_DELETE_NO_MOVE',
        recordedAt: utcNowIso(),
      };
      atomicWriteJson(receiptsPath, { receipts, partialPromotion: true, promotedPaths });
      atomicWriteJson(path.join(absEvidence, 'verdict.json'), partialState);
      throw new HelperError(
        'PARTIAL_PROMOTION_NOT_READY',
        `Atomic promotion failed on ${dist.targetId} after promoting ${promotedPaths.length} path(s); marked NOT_READY without rollback`,
        partialState
      );
    }

    promotedPaths.push(dist.destination);
    ledger.targets[dist.targetId] = {
      ...ledger.targets[dist.targetId],
      status: 'promoted',
      promotedAt: receipt.attemptedAt,
    };
    saveLedger(absEvidence, ledger);
    if (overrides?.onAfterTargetPromoted) {
      overrides.onAfterTargetPromoted(dist, [...promotedPaths]);
    }
  }

  // Re-verify pre-existing non-target entries and tool/source hashes unchanged post-promotion
  const postRootEntries = fs
    .readdirSync(ctx.cacheRoot)
    .filter((name) => !new Set(ctx.targets.map((t) => t.destBase)).has(name))
    .sort()
    .map((name) => {
      const est = fs.lstatSync(path.join(ctx.cacheRoot, name));
      return {
        name,
        type: est.isSymbolicLink() ? 'symlink' : est.isDirectory() ? 'dir' : est.isFile() ? 'file' : 'other',
        mode: est.mode & 0o777,
      };
    });
  if (JSON.stringify(postRootEntries) !== JSON.stringify(preInventory.existingNonTargetEntries)) {
    throw new HelperError('POST_PROMOTION_CACHE_DRIFT', 'Pre-existing non-target cache entries changed after promotion');
  }
  validateDispatchInputs(inputsPath, overrides);

  const elapsedSec = (Date.now() - runStartMs) / 1000;
  ledger.activeSecondsTotal = Number((priorRunActiveSeconds + elapsedSec).toFixed(6));
  saveLedger(absEvidence, ledger);

  const evidenceBytes = assertEvidenceBudget(absEvidence, ctx.stagingDir, ctx.budget);

  const acceptance = {
    schema: 'warsha-chromium-prereq-acceptance/v1',
    ok: true,
    hostCacheReady: true,
    rresVisibilityStatus: 'RRES_UNRESOLVED_NOT_AUTHORIZED',
    publisherChecksumVerified: false,
    provenanceTrust: 'TLS_OBSERVED_PROVENANCE_ONLY',
    browserLaunchTested: false,
    dependenciesValidated: false,
    totalNewCacheBytes,
    evidenceBytesExcludingStaging: evidenceBytes,
    promotedTargets: verifiedDists.map((d) => ({
      targetId: d.targetId,
      destination: d.destination,
      fileCount: d.fileCount,
      totalBytes: d.totalBytes,
      archiveObservedSha256: d.archiveObservedSha256,
    })),
    completedAt: utcNowIso(),
  };

  const verdict = {
    schema: 'warsha-chromium-prereq-verdict/v1',
    status: 'HOST_CACHE_READY_ONLY',
    hostCacheReady: true,
    partialPromotion: false,
    rresVisibilityStatus: 'RRES_UNRESOLVED_NOT_AUTHORIZED',
    publisherChecksumVerified: false,
    provenanceTrust: 'TLS_OBSERVED_PROVENANCE_ONLY',
    browserLaunchTested: false,
    dependenciesValidated: false,
    note: 'Host cache populated for exact targets only. RRES private HOME/XDG visibility and qualification acceptance remain unresolved.',
    completedAt: utcNowIso(),
  };

  const summary = {
    schema: 'warsha-chromium-prereq-verify-promote/v1',
    ok: true,
    acceptance,
    verdict,
    receipts,
  };
  atomicWriteJson(path.join(absEvidence, 'acceptance.json'), acceptance);
  atomicWriteJson(path.join(absEvidence, 'verdict.json'), verdict);
  atomicWriteJson(path.join(absEvidence, 'verify-promote.json'), summary);
  return summary;
}

function parseCliArgs(argv) {
  if (argv.length === 0) {
    throw new HelperError('USAGE', 'Usage: cache-prereq.mjs <preflight|fetch-extract|verify-promote> --inputs <path> --evidence <dir>');
  }
  const subcommand = argv[0];
  let inputsPath = null;
  let evidenceDir = null;
  for (let i = 1; i < argv.length; i += 1) {
    if (argv[i] === '--inputs' && i + 1 < argv.length) {
      inputsPath = argv[++i];
    } else if (argv[i] === '--evidence' && i + 1 < argv.length) {
      evidenceDir = argv[++i];
    } else {
      throw new HelperError('USAGE', `Unknown or incomplete argument: ${argv[i]}`);
    }
  }
  if (!inputsPath || !evidenceDir) {
    throw new HelperError('USAGE', 'Both --inputs and --evidence are required');
  }
  return { subcommand, inputsPath, evidenceDir };
}

async function main() {
  const { subcommand, inputsPath, evidenceDir } = parseCliArgs(process.argv.slice(2));
  let result;
  if (subcommand === 'preflight') {
    result = await runPreflight({ inputsPath, evidenceDir }, null);
  } else if (subcommand === 'fetch-extract') {
    result = await runFetchExtract({ inputsPath, evidenceDir }, null);
  } else if (subcommand === 'verify-promote') {
    result = await runVerifyPromote({ inputsPath, evidenceDir }, null);
  } else {
    throw new HelperError('USAGE', `Unknown subcommand: ${subcommand}`);
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    const out = {
      ok: false,
      code: err instanceof HelperError ? err.code : 'UNEXPECTED_ERROR',
      error: err.message,
      details: err instanceof HelperError ? err.details : null,
    };
    process.stderr.write(`${JSON.stringify(out)}\n`);
    process.exit(1);
  });
}
