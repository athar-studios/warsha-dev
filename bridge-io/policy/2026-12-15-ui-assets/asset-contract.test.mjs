// A0 implementer selfcheck: negative controls + positive synthetic-manifest pass.
// No install, no build, no network. Synthetic dist/logs/toolchain live in a temp dir;
// Source assertions use a separate local-only fixture checkout at exact f67788c,
// never the implementation HEAD (which necessarily changes when helpers commit).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
  expectedSourceInputs,
  git,
  gitBytes,
  distHashMap,
  nodeModulesMap,
  parsePnpmLock,
  sha256,
  verifyManifest,
  liveSourceInputs,
  toolchainMetadata,
  validateGateRecords,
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
    // Reproduce pnpm's generated workspace links and desktop-local .bin layout,
    // without invoking pnpm/install/build or copying stale node_modules.
    const lock = parsePnpmLock(gitBytes(root, `${SOURCE_COMMIT}:pnpm-lock.yaml`));
    for (const ws of WORKSPACE_IMPORTERS) await mkdir(join(root, ws, 'node_modules/.bin'), { recursive: true });
    await mkdir(join(root, 'node_modules/.pnpm'), { recursive: true });
    for (const [tool, pkg, rawBin] of [['tsc', 'typescript', './bin/tsc'], ['vite', 'vite', './bin/vite.js']]) {
      const normBin = posix.normalize(rawBin);
      const version = lock.importers['apps/desktop'].devDependencies[pkg].version.split('(')[0];
      const pkgRoot = join(root, 'node_modules/.pnpm', `${pkg}@${version}`, 'node_modules', pkg);
      await mkdir(join(pkgRoot, 'bin'), { recursive: true });
      await writeFile(join(pkgRoot, 'package.json'), JSON.stringify({ name: pkg, version, bin: { [tool]: rawBin } }));
      await writeFile(join(pkgRoot, normBin), '// fixture executable bytes; never executed\n');
      await symlink(pkgRoot, join(root, 'apps/desktop/node_modules', pkg));
      await writeFile(
        join(root, 'apps/desktop/node_modules/.bin', tool),
        `#!/bin/sh\nbasedir=$(dirname "$0")\nif [ -x "$basedir/node" ]; then\n  exec "$basedir/node"  "$basedir/../${pkg}/${normBin}" "$@"\nelse\n  exec node  "$basedir/../${pkg}/${normBin}" "$@"\nfi\n`,
      );
    }
    await symlink(join(root, 'packages/client'), join(root, 'apps/desktop/node_modules/client-fixture'));
    await mkdir(join(root, 'apps/desktop/dist'), { recursive: true });
    await writeFile(join(root, 'apps/desktop/dist/index.html'), 'generated fixture');
    return realpath(root);
  })();
  return sourceFixture;
}

async function toolEntry(path) {
  const resolvedPath = await realpath(path);
  const version = execFileSync(resolvedPath, ['--version'], { encoding: 'utf8', env: { HOME: '/home/moe', PATH: '/usr/bin:/bin' }, timeout: 30000 }).trim();
  return { path, resolvedPath, version, sha256: sha256(await readFile(resolvedPath)) };
}

const opts = m => ({ assetRoot: m.assetRoot });
const clone = o => JSON.parse(JSON.stringify(o));
let baseTemplate;

function getBaseTemplate() {
  baseTemplate ??= (async () => {
    const root = await sourceFixtureRoot();
    assert.equal(git(root, 'rev-parse', 'HEAD'), SOURCE_COMMIT);
    const expectedInputs = await expectedSourceInputs(root);
    const lockBytes = gitBytes(root, `${SOURCE_COMMIT}:pnpm-lock.yaml`);
    const parsed = parsePnpmLock(lockBytes);
    assert.equal(parsed.lockfileVersion, '9.0');
    for (const imp of WORKSPACE_IMPORTERS) assert(parsed.importers[imp], `importer missing: ${imp}`);
    assert(Object.keys(parsed.packages).length > 50, 'expected many parsed packages');
    const toolchain = await toolchainMetadata(root);
    const nodeModules = await nodeModulesMap(root);
    return {
      root,
      manifestTemplate: {
        schema: SCHEMA,
        run_id: RUN_ID,
        sourceCommit: SOURCE_COMMIT,
        sourceRoot: resolve(root),
        sourceRootTree: SOURCE_ROOT_TREE,
        sourceTrees: { ...SOURCE_TREES },
        sourceInputs: expectedInputs,
        optionalConfigPresence: { '.npmrc': false, 'pnpmfile.cjs': false, '.pnpmfile.cjs': false, patches: false },
        dependencyClosure: {
          storeDir: '/home/moe/.local/share/pnpm/store/warsha-ui-assets-f67788c',
          lockfileSha256: sha256(lockBytes),
          lockfileVersion: '9.0',
          importers: parsed.importers,
          packages: parsed.packages,
          snapshots: parsed.snapshots,
          nodeModules,
        },
        trackedStatusBefore: '',
        trackedStatusAfter: '',
        toolchain,
      },
    };
  })();
  return baseTemplate;
}

async function buildBaseManifest() {
  const { root, manifestTemplate } = await getBaseTemplate();
  const tmp = await mkdtemp(join(tmpdir(), 'warsha-ui-assets-test-'));
  const distDir = join(tmp, 'apps/desktop/dist');
  await mkdir(join(distDir, 'assets'), { recursive: true });
  await writeFile(join(distDir, 'index.html'), '<html>fixture</html>\n');
  await writeFile(join(distDir, 'assets/app.js'), 'fixture\n');
  const installLog = join(tmp, 'install.log');
  const buildLog = join(tmp, 'build.log');
  await writeFile(installLog, 'install fixture\n');
  await writeFile(buildLog, 'build fixture\n');
  const capturePath = join(tmp, 'capture-result.json');
  const capture = { run_id: RUN_ID, sourceCommit: SOURCE_COMMIT, ok: true, createdAt: iso(Date.now()) };
  const captureBytes = Buffer.from(`${JSON.stringify(capture, null, 2)}\n`);
  await writeFile(capturePath, captureBytes);
  const t0 = Date.now();
  const manifest = {
    ...structuredClone(manifestTemplate),
    createdAt: iso(t0),
    assetRoot: resolve(distDir),
    files: await distHashMap(distDir),
    install: { command: INSTALL_COMMAND, logPath: resolve(installLog), logSha256: sha256(await readFile(installLog)), exitCode: 0, startedAt: iso(t0), finishedAt: iso(t0 + 1000), trackedStatusBefore: '', trackedStatusAfter: '' },
    build: { command: BUILD_COMMAND, logPath: resolve(buildLog), logSha256: sha256(await readFile(buildLog)), exitCode: 0, startedAt: iso(t0 + 2000), finishedAt: iso(t0 + 3000), trackedStatusBefore: '', trackedStatusAfter: '' },
    captureResult: { path: resolve(capturePath), sha256: sha256(captureBytes) },
  };
  return { manifest, tmp, distDir, root };
}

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

test('R1 realistic generated roots accepted but unexpected source rejected', async () => {
  const root = await sourceFixtureRoot();
  assert.deepEqual(await liveSourceInputs(root), await expectedSourceInputs(root));
  const extra = join(root, 'apps/desktop/unexpected-source.ts');
  await writeFile(extra, 'unexpected');
  await assert.rejects(liveSourceInputs(root), /file set differs/);
  // Only this known disposable-fixture file is removed.
  await rm(extra);
});

test('R2 real lockfile known nested versions and inline integrity are preserved', () => {
  const bytes = gitBytes(repoRoot, `${SOURCE_COMMIT}:pnpm-lock.yaml`);
  const parsed = parsePnpmLock(bytes);
  assert.deepEqual(parsed.importers['packages/client'].dependencies['openapi-typescript-fetch'], { specifier: '^2.2.1', version: '2.2.1' });
  assert.equal(parsed.importers['apps/desktop'].devDependencies.typescript.version, '5.9.3');
  const integrity = /'@adobe\/css-tools@4\.5\.0':\n    resolution: \{integrity: ([^}]+)\}/.exec(bytes.toString())[1];
  assert(integrity.startsWith('sha512-'));
  assert.equal(parsed.packages['@adobe/css-tools@4.5.0'].resolution.integrity, integrity);
  assert.throws(() => parsePnpmLock(Buffer.from(bytes.toString().replace(`integrity: ${integrity}`, 'removed: true'))), /missing integrity/);
});

test('R2 manifest integrity deletion and replacement are rejected', async () => {
  const { manifest } = await buildBaseManifest();
  for (const value of [undefined, 'sha512-tampered']) {
    const m = clone(manifest);
    m.dependencyClosure.packages['@adobe/css-tools@4.5.0'].resolution.integrity = value;
    await assert.rejects(verifyManifest(m, opts(m)), /packages must equal/);
  }
});

test('R3 workspace link omission and arbitrary desktop tool routing are rejected', async () => {
  const { manifest } = await buildBaseManifest();
  assert(Object.keys(manifest.dependencyClosure.nodeModules.workspaceLinks).some(k => k.startsWith('apps/desktop/node_modules/')));
  const m = clone(manifest);
  m.dependencyClosure.nodeModules.workspaceLinks = {};
  await assert.rejects(verifyManifest(m, opts(m)), /nodeModules map mismatch/);
  for (const tool of ['tsc', 'vite']) {
    const changed = clone(manifest);
    changed.toolchain[tool] = changed.toolchain.node;
    await assert.rejects(verifyManifest(changed, opts(changed)), /exact desktop tools/);
    const version = clone(manifest);
    version.toolchain[tool].version = 'invented';
    await assert.rejects(verifyManifest(version, opts(version)), /exact desktop tools/);
  }
});

test('R4 both gate receipts require explicit clean statuses and ordered times', async () => {
  const { manifest } = await buildBaseManifest();
  validateGateRecords(manifest.install, manifest.build);
  for (const gate of ['install', 'build']) {
    for (const status of ['trackedStatusBefore', 'trackedStatusAfter']) {
      for (const bad of [undefined, ' M tsconfig.json']) {
        const m = clone(manifest);
        m[gate][status] = bad;
        assert.throws(() => validateGateRecords(m.install, m.build), /required clean/);
      }
    }
    const m = clone(manifest);
    m[gate].startedAt = m[gate].finishedAt;
    m[gate].finishedAt = manifest[gate].startedAt;
    assert.throws(() => validateGateRecords(m.install, m.build), /reversed/);
  }
});

test('R3 on-disk workspace link replacement and wrapper misrouting are detected', async () => {
  const { manifest, root } = await buildBaseManifest();
  const link = join(root, 'apps/desktop/node_modules/client-fixture');
  await rm(link); // exact fixture-owned symlink, not a source file
  await symlink(join(root, 'packages/ui'), link);
  await assert.rejects(verifyManifest(manifest, opts(manifest)), /nodeModules map mismatch/);
  await rm(link);
  await symlink(join(root, 'packages/client'), link);
  const wrapper = join(root, 'apps/desktop/node_modules/.bin/vite');
  const original = await readFile(wrapper);
  await writeFile(wrapper, '#!/bin/sh\nexec /usr/bin/node --version\n');
  await assert.rejects(toolchainMetadata(root), /misroutes/);
  await writeFile(wrapper, original);
});

test('R5 bin normalization and real exec wrapper check reject spoofed comments and escaping bins', async () => {
  const { root } = await buildBaseManifest();
  const wrapper = join(root, 'apps/desktop/node_modules/.bin/vite');
  const originalWrapper = await readFile(wrapper);
  const vitePkgPath = join(root, 'apps/desktop/node_modules/vite/package.json');
  const originalVitePkg = await readFile(vitePkgPath);
  try {
    // Plain relative bin ("bin/vite.js", matching vite@5.4.21) also passes alongside "./bin/tsc".
    const vitePkg = JSON.parse(originalVitePkg);
    vitePkg.bin.vite = 'bin/vite.js';
    await writeFile(vitePkgPath, JSON.stringify(vitePkg));
    const tc = await toolchainMetadata(root);
    assert.equal(tc.tsc.version, '5.9.3');

    // Comment spoof with exec pointing to wrong target (tsc instead of vite) must fail.
    await writeFile(
      wrapper,
      '#!/bin/sh\n# exec "$basedir/node" "$basedir/../vite/bin/vite.js" "$@"\nexec node "$basedir/../typescript/bin/tsc" "$@"\n',
    );
    await assert.rejects(toolchainMetadata(root), /misroutes/);

    // Inline comment on wrong exec target must fail.
    await writeFile(wrapper, '#!/bin/sh\nexec /usr/bin/node "$basedir/../typescript/bin/tsc" # /vite/bin/vite.js\n');
    await assert.rejects(toolchainMetadata(root), /misroutes/);

    // Comment-only wrapper without exec must fail.
    await writeFile(wrapper, '#!/bin/sh\n# /vite/bin/vite.js\n');
    await assert.rejects(toolchainMetadata(root), /missing exec/);

    // Escaping or absolute package.json bin values must fail.
    await writeFile(wrapper, originalWrapper);
    for (const badBin of ['../evil.js', '/tmp/evil.js']) {
      const badPkg = JSON.parse(originalVitePkg);
      badPkg.bin.vite = badBin;
      await writeFile(vitePkgPath, JSON.stringify(badPkg));
      await assert.rejects(toolchainMetadata(root), /relative bin|escapes package root/);
    }
  } finally {
    await writeFile(wrapper, originalWrapper);
    await writeFile(vitePkgPath, originalVitePkg);
  }
});

test('PLAN.v4 warsha-ui-assets-f67788c contract pins offline store and rejects stale store/v3 and store/v11', async () => {
  assert.equal(STORE_DIR, '/home/moe/.local/share/pnpm/store/warsha-ui-assets-f67788c');
  assert(INSTALL_COMMAND.endsWith('--offline --frozen-lockfile --ignore-scripts --store-dir /home/moe/.local/share/pnpm/store/warsha-ui-assets-f67788c'));
  const { manifest } = await buildBaseManifest();
  for (const staleStore of ['/home/moe/.local/share/pnpm/store/v3', '/home/moe/.local/share/pnpm/store/v11']) {
    const stale = clone(manifest);
    stale.dependencyClosure.storeDir = staleStore;
    await assert.rejects(verifyManifest(stale, opts(stale)), /warsha-ui-assets-f67788c/);
    const staleCmd = clone(manifest);
    staleCmd.install.command = INSTALL_COMMAND.replace(STORE_DIR, staleStore);
    await assert.rejects(verifyManifest(staleCmd, opts(staleCmd)));
  }
});

test('regression: exact source HEAD with dirty tracked bytes is rejected', async () => {
  const { manifest, root } = await buildBaseManifest();
  assert.equal(git(root, 'rev-parse', 'HEAD'), SOURCE_COMMIT);
  // Last test mutates only the disposable fixture, never <IMPL_DIR>.
  await writeFile(join(root, 'tsconfig.json'), 'dirty fixture bytes\n');
  assert.notEqual(git(root, 'status', '--porcelain', '--untracked-files=no'), '');
  await assert.rejects(verifyManifest(manifest, opts(manifest)), /tracked status must be empty/);
});
