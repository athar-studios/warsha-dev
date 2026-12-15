// Provenance assembly (gate A2b). Runs once in <IMPL_DIR>, reads a clean build
// checkout read-only and an exclusive evidence dir, emits capture-result.json
// and asset-provenance.json with exclusive-create flags. Any failure preserves
// already-written partial evidence and stops without dirtying the build root.
// Builtin-only imports; no network, no installs, no builds of its own.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, open, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  BUILD_COMMAND,
  INSTALL_COMMAND,
  RUN_ID,
  SCHEMA,
  SOURCE_COMMIT,
  SOURCE_ROOT_TREE,
  SOURCE_TREES,
  STORE_DIR,
  WORKSPACE_IMPORTERS,
  distHashMap,
  expectedSourceInputs,
  git,
  gitBytes,
  liveSourceInputs,
  nodeModulesMap,
  OPTIONAL_ROOT_CONFIGS,
  parsePnpmLock,
  sha256,
} from './asset-contract.mjs';

const args = process.argv.slice(2);
function arg(name) {
  const i = args.indexOf(name);
  assert(i >= 0 && args[i + 1], `missing required argument ${name}`);
  return args[i + 1];
}
const buildRootArg = resolve(arg('--build-root'));
const evidenceDirArg = resolve(arg('--evidence-dir'));
const now = () => new Date().toISOString();
const startedAt = now();
const record = { run_id: RUN_ID, sourceCommit: SOURCE_COMMIT, sourceRoot: buildRootArg, evidenceDir: evidenceDirArg, startedAt, ok: false };
let manifestPath = null;
let capturePath = null;
try {
  assert.equal(args.length, 4, 'usage: node assemble-provenance.mjs --build-root BUILD_DIR --evidence-dir EVIDENCE_DIR');
  const buildRoot = await realpath(buildRootArg);
  assert.equal(git(buildRoot, 'rev-parse', 'HEAD'), SOURCE_COMMIT, 'buildRoot HEAD must equal source commit');
  assert.equal(git(buildRoot, 'status', '--porcelain', '--untracked-files=no'), '', 'buildRoot tracked status must be empty');
  const evidenceDir = await realpath(evidenceDirArg);
  await mkdir(evidenceDir, { recursive: true });
  const gateRecords = JSON.parse(await readFile(join(evidenceDir, 'gate-records.json'), 'utf8'));
  const gates = {};
  for (const name of ['install', 'build']) {
    const g = gateRecords[name];
    assert(g && typeof g === 'object', `gate record missing: ${name}`);
    assert.equal(g.command, name === 'install' ? INSTALL_COMMAND : BUILD_COMMAND, `${name} command must equal frozen gate`);
    assert.equal(g.exitCode, 0, `${name} exitCode must be 0`);
    assert.equal(typeof g.logPath, 'string', `${name} gate record logPath required`);
    assert(g.logPath.length > 0, `${name} gate record logPath required`);
    const logBytes = await readFile(await realpath(g.logPath));
    assert.equal(g.logSha256, sha256(logBytes), `${name} gate record logSha256 mismatch`);
    gates[name] = { command: g.command, logPath: await realpath(g.logPath), logSha256: sha256(logBytes), exitCode: g.exitCode, startedAt: g.startedAt, finishedAt: g.finishedAt, trackedStatusBefore: g.trackedStatusBefore ?? '', trackedStatusAfter: g.trackedStatusAfter ?? '' };
  }
  assert(Date.parse(gates.install.finishedAt) <= Date.parse(gates.build.startedAt), 'install must finish before build starts');
  const expectedInputs = await expectedSourceInputs(buildRoot);
  const liveInputs = await liveSourceInputs(buildRoot);
  assert.deepEqual(liveInputs, expectedInputs, 'live source inputs must equal git expected map');
  const optionalConfigPresence = {};
  for (const name of OPTIONAL_ROOT_CONFIGS) { try { await lstat(resolve(buildRoot, name)); optionalConfigPresence[name] = true; } catch { optionalConfigPresence[name] = false; } }
  const lockBytes = gitBytes(buildRoot, `${SOURCE_COMMIT}:pnpm-lock.yaml`);
  const parsed = parsePnpmLock(lockBytes);
  const nodeModules = await nodeModulesMap(buildRoot);
  const dependencyClosure = {
    storeDir: STORE_DIR,
    lockfileSha256: sha256(lockBytes),
    lockfileVersion: parsed.lockfileVersion,
    importers: parsed.importers,
    packages: parsed.packages,
    snapshots: parsed.snapshots,
    nodeModules,
  };
  const toolchain = {};
  const toolDefs = [
    ['node', '/usr/bin/node'],
    ['pnpm', '/home/moe/.local/bin/pnpm'],
    ['tsc', resolve(buildRoot, 'node_modules/.bin/tsc')],
    ['vite', resolve(buildRoot, 'node_modules/.bin/vite')],
  ];
  for (const [tool, path] of toolDefs) {
    const resolvedPath = await realpath(path);
    const versionOut = execFileSync(resolvedPath, ['--version'], { encoding: 'utf8', env: { HOME: '/home/moe', PATH: '/usr/bin:/bin' }, timeout: 30000 }).trim();
    toolchain[tool] = { path, resolvedPath, version: versionOut, sha256: sha256(await readFile(resolvedPath)) };
  }
  const assetRoot = resolve(buildRoot, 'apps/desktop/dist');
  const files = await distHashMap(await realpath(assetRoot));
  manifestPath = join(evidenceDir, 'asset-provenance.json');
  capturePath = join(evidenceDir, 'capture-result.json');
  const capture = {
    run_id: RUN_ID,
    sourceCommit: SOURCE_COMMIT,
    sourceRoot: buildRoot,
    assetRoot: await realpath(assetRoot),
    evidenceDir,
    createdAt: now(),
    ok: true,
    fileCount: Object.keys(files).length,
    install: { logPath: gates.install.logPath, logSha256: gates.install.logSha256, exitCode: gates.install.exitCode },
    build: { logPath: gates.build.logPath, logSha256: gates.build.logSha256, exitCode: gates.build.exitCode },
    sourceInputsCount: Object.keys(expectedInputs).length,
    toolchainTools: Object.keys(toolchain).sort(),
  };
  const captureBytes = Buffer.from(`${JSON.stringify(capture, null, 2)}\n`);
  await writeFile(capturePath, captureBytes, { flag: 'wx' });
  const manifest = {
    schema: SCHEMA,
    run_id: RUN_ID,
    createdAt: now(),
    sourceCommit: SOURCE_COMMIT,
    sourceRoot: buildRoot,
    sourceRootTree: git(buildRoot, 'rev-parse', `${SOURCE_COMMIT}^{tree}`),
    sourceTrees: { ...SOURCE_TREES },
    sourceInputs: expectedInputs,
    optionalConfigPresence,
    dependencyClosure,
    assetRoot: await realpath(assetRoot),
    files,
    trackedStatusBefore: gates.install.trackedStatusBefore ?? '',
    trackedStatusAfter: gates.build.trackedStatusAfter ?? '',
    toolchain,
    install: gates.install,
    build: gates.build,
    captureResult: { path: await realpath(capturePath), sha256: sha256(captureBytes) },
  };
  assert.equal(manifest.sourceRootTree, SOURCE_ROOT_TREE, 'sourceRootTree mismatch at assembly');
  assert.equal(git(buildRoot, 'status', '--porcelain', '--untracked-files=no'), '', 'buildRoot must remain tracked-clean after assembly');
  await writeFile(manifestPath, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`), { flag: 'wx' });
  record.ok = true;
  record.manifestPath = manifestPath;
  record.capturePath = capturePath;
  record.manifestSha256 = sha256(await readFile(manifestPath));
  record.fileCount = Object.keys(files).length;
  console.log(JSON.stringify({ ok: true, manifestPath, capturePath, manifestSha256: record.manifestSha256 }));
} catch (error) {
  record.ok = false;
  record.error = error?.message ?? String(error);
  console.error(record.error);
  process.exitCode = 1;
} finally {
  record.finishedAt = now();
  // Receipt of assembly outcome. Never overwrite: exclusive create.
  const receiptPath = join(evidenceDirArg, 'assemble-result.json');
  try {
    await mkdir(dirname(receiptPath), { recursive: true });
    const handle = await open(receiptPath, 'wx');
    await handle.writeFile(`${JSON.stringify(record, null, 2)}\n`);
    await handle.close();
  } catch (e) {
    console.error(`assemble receipt write failed: ${e?.message ?? e}`);
    process.exitCode = 1;
  }
}
