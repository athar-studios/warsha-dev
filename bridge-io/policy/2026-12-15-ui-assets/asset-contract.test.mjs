// A0 implementer selfcheck: negative controls + positive synthetic-manifest pass.
// No install, no build, no network. Synthetic dist/logs/toolchain live in a temp dir;
// Source assertions use a separate local-only fixture checkout at exact f67788c,
// never the implementation HEAD (which necessarily changes when helpers commit).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUILD_COMMAND,
  INSTALL_COMMAND,
  RUN_ID,
  SCHEMA,
  SOURCE_COMMIT,
  SOURCE_ROOT_TREE,
  SOURCE_TREES,
  WORKSPACE_IMPORTERS,
  expectedSourceInputs,
  git,
  gitBytes,
  distHashMap,
  nodeModulesMap,
  parsePnpmLock,
  sha256,
  verifyManifest,
} from './asset-contract.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const iso = d => new Date(d).toISOString();
let sourceFixture;

function sourceFixtureRoot() {
  sourceFixture ??= (async () => {
    const parent = await mkdtemp(join(tmpdir(), 'warsha-source-fixture-'));
    const root = join(parent, 'source');
    const env = { HOME: '/home/moe', PATH: '/usr/bin:/bin' };
    // Local shared objects only: no remote, install, build, or implementation edits.
    execFileSync('/usr/bin/git', ['clone', '--shared', '--no-checkout', '--quiet', repoRoot, root], { env });
    execFileSync('/usr/bin/git', ['checkout', '--quiet', '--detach', SOURCE_COMMIT], { cwd: root, env });
    assert.equal(git(root, 'rev-parse', 'HEAD'), SOURCE_COMMIT);
    assert.equal(git(root, 'status', '--porcelain', '--untracked-files=no'), '');
    return realpath(root);
  })();
  return sourceFixture;
}

async function toolEntry(path) {
  const resolvedPath = await realpath(path);
  const version = execFileSync(resolvedPath, ['--version'], { encoding: 'utf8', env: { HOME: '/home/moe', PATH: '/usr/bin:/bin' }, timeout: 30000 }).trim();
  return { path, resolvedPath, version, sha256: sha256(await readFile(resolvedPath)) };
}

async function buildBaseManifest() {
  const root = await sourceFixtureRoot();
  assert.equal(git(root, 'rev-parse', 'HEAD'), SOURCE_COMMIT);
  const tmp = await mkdtemp(join(tmpdir(), 'warsha-ui-assets-test-'));
  const distDir = join(tmp, 'apps/desktop/dist');
  await mkdir(join(distDir, 'assets'), { recursive: true });
  await writeFile(join(distDir, 'index.html'), '<html>fixture</html>\n');
  await writeFile(join(distDir, 'assets/app.js'), 'fixture\n');
  const installLog = join(tmp, 'install.log');
  const buildLog = join(tmp, 'build.log');
  await writeFile(installLog, 'install fixture\n');
  await writeFile(buildLog, 'build fixture\n');
  const expectedInputs = await expectedSourceInputs(root);
  const lockBytes = gitBytes(root, `${SOURCE_COMMIT}:pnpm-lock.yaml`);
  const parsed = parsePnpmLock(lockBytes);
  assert.equal(parsed.lockfileVersion, '9.0');
  for (const imp of WORKSPACE_IMPORTERS) assert(parsed.importers[imp], `importer missing: ${imp}`);
  assert(Object.keys(parsed.packages).length > 50, 'expected many parsed packages');
  const capturePath = join(tmp, 'capture-result.json');
  const capture = { run_id: RUN_ID, sourceCommit: SOURCE_COMMIT, ok: true, createdAt: iso(Date.now()) };
  const captureBytes = Buffer.from(`${JSON.stringify(capture, null, 2)}\n`);
  await writeFile(capturePath, captureBytes);
  const node = await toolEntry('/usr/bin/node');
  const pnpm = await toolEntry('/home/moe/.local/bin/pnpm');
  const t0 = Date.now();
  const manifest = {
    schema: SCHEMA,
    run_id: RUN_ID,
    createdAt: iso(t0),
    sourceCommit: SOURCE_COMMIT,
    sourceRoot: resolve(root),
    sourceRootTree: SOURCE_ROOT_TREE,
    sourceTrees: { ...SOURCE_TREES },
    sourceInputs: expectedInputs,
    optionalConfigPresence: { '.npmrc': false, 'pnpmfile.cjs': false, '.pnpmfile.cjs': false, patches: false },
    dependencyClosure: {
      storeDir: '/home/moe/.local/share/pnpm/store/v3',
      lockfileSha256: sha256(lockBytes),
      lockfileVersion: '9.0',
      importers: parsed.importers,
      packages: parsed.packages,
      snapshots: parsed.snapshots,
      nodeModules: { files: {}, symlinks: {}, rootLinks: {}, workspaceLinks: {} },
    },
    assetRoot: resolve(distDir),
    files: await distHashMap(distDir),
    trackedStatusBefore: '',
    trackedStatusAfter: '',
    toolchain: { node, pnpm, tsc: node, vite: node },
    install: { command: INSTALL_COMMAND, logPath: resolve(installLog), logSha256: sha256(await readFile(installLog)), exitCode: 0, startedAt: iso(t0), finishedAt: iso(t0 + 1000), trackedStatusBefore: '', trackedStatusAfter: '' },
    build: { command: BUILD_COMMAND, logPath: resolve(buildLog), logSha256: sha256(await readFile(buildLog)), exitCode: 0, startedAt: iso(t0 + 2000), finishedAt: iso(t0 + 3000), trackedStatusBefore: '', trackedStatusAfter: '' },
    captureResult: { path: resolve(capturePath), sha256: sha256(captureBytes) },
  };
  return { manifest, tmp, distDir, root };
}
const opts = m => ({ allowMissingNodeModules: true, assetRoot: m.assetRoot });
const clone = o => JSON.parse(JSON.stringify(o));

test('p2son: positive synthetic manifest passes strict contract', async () => {
  const { manifest } = await buildBaseManifest();
  const result = await verifyManifest(manifest, opts(manifest));
  assert.equal(result.sourceCommit, SOURCE_COMMIT);
  assert(result.fileCount >= 2);
});

test('negative: missing tsconfig.json in sourceInputs', async () => {
  const { manifest } = await buildBaseManifest();
  const m = clone(manifest);
  delete m.sourceInputs['tsconfig.json'];
  await assert.rejects(verifyManifest(m, opts(m)), /manifest sourceInputs|live sourceInputs|expected/);
});

test('negative: sourceInput mode mismatch', async () => {
  const { manifest } = await buildBaseManifest();
  const m = clone(manifest);
  m.sourceInputs['tsconfig.json'].mode = '100755';
  await assert.rejects(verifyManifest(m, opts(m)));
});

test('negative: dependencyClosure tampering (package version)', async () => {
  const { manifest } = await buildBaseManifest();
  const m = clone(manifest);
  const key = Object.keys(m.dependencyClosure.packages)[0];
  assert(key);
  m.dependencyClosure.packages[key].version = '0.0.0-tampered';
  await assert.rejects(verifyManifest(m, opts(m)));
});

test('negative: lockfile hash tampering', async () => {
  const { manifest } = await buildBaseManifest();
  const m = clone(manifest);
  m.dependencyClosure.lockfileSha256 = '0'.repeat(64);
  await assert.rejects(verifyManifest(m, opts(m)), /lockfile/);
});

test('negative: escaping node_modules symlink', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'warsha-nm-test-'));
  try {
    await mkdir(join(tmp, 'node_modules/.pnpm/pkg'), { recursive: true });
    await writeFile(join(tmp, 'node_modules/.pnpm/pkg/real.txt'), 'real\n');
    await symlink('/etc/passwd', join(tmp, 'node_modules/.pnpm/pkg/esc'));
    await assert.rejects(nodeModulesMap(await realpath(tmp)), /escapes build root/);
  } finally { await rm(tmp, { recursive: true, force: true }); }
});

test('negative: missing dist file entry', async () => {
  const { manifest } = await buildBaseManifest();
  const m = clone(manifest);
  delete m.files['assets/app.js'];
  await assert.rejects(verifyManifest(m, opts(m)));
});

test('negative: extra dist file on disk', async () => {
  const { manifest, distDir } = await buildBaseManifest();
  await writeFile(join(distDir, 'extra.txt'), 'extra\n');
  await assert.rejects(verifyManifest(manifest, opts(manifest)));
});

test('negative: symlink dist file', async () => {
  const { distDir } = await buildBaseManifest();
  await symlink(join(distDir, 'index.html'), join(distDir, 'alias.html'));
  await assert.rejects(distHashMap(distDir), /symlink/);
});

test('negative: wrong tool hash', async () => {
  const { manifest } = await buildBaseManifest();
  const m = clone(manifest);
  m.toolchain.node.sha256 = 'f'.repeat(64);
  await assert.rejects(verifyManifest(m, opts(m)));
});

test('negative: nonzero build exit', async () => {
  const { manifest } = await buildBaseManifest();
  const m = clone(manifest);
  m.build.exitCode = 124;
  await assert.rejects(verifyManifest(m, opts(m)));
});

test('negative: forbidden installer key', async () => {
  const { manifest } = await buildBaseManifest();
  const m = clone(manifest);
  m.installerPass = true;
  await assert.rejects(verifyManifest(m, opts(m)), /forbidden/);
});

test('negative: non-clean / non-source checkout rejected', async () => {
  const { manifest } = await buildBaseManifest();
  const tmp = await mkdtemp(join(tmpdir(), 'warsha-dirty-test-'));
  try {
    execFileSync('/usr/bin/git', ['init', '-q'], { cwd: tmp, env: { HOME: '/home/moe', PATH: '/usr/bin:/bin', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    await writeFile(join(tmp, 'file.txt'), 'committed\n');
    execFileSync('/usr/bin/git', ['add', 'file.txt'], { cwd: tmp, env: { HOME: '/home/moe', PATH: '/usr/bin:/bin' } });
    execFileSync('/usr/bin/git', ['commit', '-qm', 'init'], { cwd: tmp, env: { HOME: '/home/moe', PATH: '/usr/bin:/bin', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    await writeFile(join(tmp, 'file.txt'), 'dirty\n');
    const m = clone(manifest);
    m.sourceRoot = resolve(tmp);
    await assert.rejects(verifyManifest(m, opts(m)));
  } finally { await rm(tmp, { recursive: true, force: true }); }
});

test('regression: exact source HEAD with dirty tracked bytes is rejected', async () => {
  const { manifest, root } = await buildBaseManifest();
  assert.equal(git(root, 'rev-parse', 'HEAD'), SOURCE_COMMIT);
  // Last test mutates only the disposable fixture, never <IMPL_DIR>.
  await writeFile(join(root, 'tsconfig.json'), 'dirty fixture bytes\n');
  assert.notEqual(git(root, 'status', '--porcelain', '--untracked-files=no'), '');
  await assert.rejects(verifyManifest(manifest, opts(manifest)), /tracked status must be empty/);
});
