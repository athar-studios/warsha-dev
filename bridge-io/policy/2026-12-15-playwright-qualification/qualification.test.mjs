import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  EXPECTED_A1_COMMAND,
  EXPECTED_A2_COMMAND,
  MANDATORY_SOURCE_INPUTS,
  combineLedgerWithMeter,
  createPhaseAttemptLedger,
  createReceiveMeterServer,
  createTransportPolicy,
  git,
  gitOptionalRevParse,
  gitTreeFiles,
  sha256,
  validateQualificationInputs,
  validateR2Evidence,
  walkInputPathOnDisk,
  walkRegularFiles,
} from './qualify.mjs';

function gitExec(cwd, ...args) {
  return execFileSync('/usr/bin/git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      HOME: process.env.HOME ?? '/home/moe',
      PATH: '/usr/bin:/bin',
      GIT_AUTHOR_NAME: 'Test Author',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test Author',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  }).trimEnd();
}

async function createSyntheticFixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'warsha-qual-fixture-')));
  const repoDir = join(root, 'repo');
  const provDir = join(root, 'provenance');
  const assetRoot = join(root, 'dist');
  const toolsDir = join(root, 'tools');
  const pwDir = join(toolsDir, 'node_modules', 'playwright');
  const pwCoreDir = join(toolsDir, 'node_modules', 'playwright-core');
  const chromeDistDir = join(toolsDir, 'chromium-9999', 'chrome-linux64');

  await mkdir(repoDir, { recursive: true });
  await mkdir(provDir, { recursive: true });
  await mkdir(assetRoot, { recursive: true });
  await mkdir(join(pwDir), { recursive: true });
  await mkdir(join(pwCoreDir), { recursive: true });
  await mkdir(join(chromeDistDir), { recursive: true });

  gitExec(repoDir, 'init', '-b', 'main');

  const files = {
    'package.json': JSON.stringify({ name: 'warsha-root', private: true }, null, 2) + '\n',
    'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
    'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n  - 'packages/*'\n",
    'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true } }, null, 2) + '\n',
    'apps/desktop/package.json': JSON.stringify({ name: 'warsha-desktop', dependencies: { '@warsha/client': 'workspace:*', '@warsha/i18n': 'workspace:*', '@warsha/ui': 'workspace:*' } }, null, 2) + '\n',
    'apps/desktop/tsconfig.json': JSON.stringify({ extends: '../../tsconfig.json', include: ['src'] }, null, 2) + '\n',
    'apps/desktop/vite.config.ts': "export default { resolve: { alias: { '@warsha/ui': '../../packages/ui/src', '@warsha/i18n': '../../packages/i18n/src', '@warsha/client': '../../packages/client/src' } } };\n",
    'apps/desktop/index.html': '<!doctype html><html><body><div id="root"></div></body></html>\n',
    'apps/desktop/src/main.ts': "import '@warsha/ui';\nimport '@warsha/i18n';\nimport '@warsha/client';\nexport const ok = true;\n",
    'packages/client/package.json': JSON.stringify({ name: '@warsha/client' }, null, 2) + '\n',
    'packages/client/tsconfig.json': JSON.stringify({ extends: '../../tsconfig.json' }, null, 2) + '\n',
    'packages/client/src/index.ts': 'export const clientVersion = 1;\n',
    'packages/i18n/package.json': JSON.stringify({ name: '@warsha/i18n' }, null, 2) + '\n',
    'packages/i18n/tsconfig.json': JSON.stringify({ extends: '../../tsconfig.json' }, null, 2) + '\n',
    'packages/i18n/src/index.ts': 'export const localeDefault = "ar";\n',
    'packages/ui/package.json': JSON.stringify({ name: '@warsha/ui' }, null, 2) + '\n',
    'packages/ui/tsconfig.json': JSON.stringify({ extends: '../../tsconfig.json' }, null, 2) + '\n',
    'packages/ui/src/index.ts': 'export const button = "btn";\n',
  };

  for (const [rel, content] of Object.entries(files)) {
    const abs = join(repoDir, rel);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content, 'utf8');
  }

  gitExec(repoDir, 'add', '.');
  gitExec(repoDir, 'commit', '-m', 'orig');
  const origCommit = git(repoDir, 'rev-parse', 'HEAD');

  // Second commit touching only unrelated file so origCommit !== selCommit while sourceInputs match
  await writeFile(join(repoDir, 'PROGRESS.md'), '# progress\n', 'utf8');
  gitExec(repoDir, 'add', 'PROGRESS.md');
  gitExec(repoDir, 'commit', '-m', 'progress only');
  const selCommit = git(repoDir, 'rev-parse', 'HEAD');

  const baselinePath = join(root, 'baseline-acceptance.json');
  const baselineGates = {
    G1: { command: 'cargo fmt --all --check', cwd: repoDir, commit: selCommit, startedAt: '2026-12-15T15:00:00Z', finishedAt: '2026-12-15T15:00:05Z', exitCode: 0, status: 'pass', logSha256: sha256('g1-log') },
    G2: { command: 'cargo test --workspace', cwd: repoDir, commit: selCommit, startedAt: '2026-12-15T15:00:06Z', finishedAt: '2026-12-15T15:01:00Z', exitCode: 0, status: 'pass', logSha256: sha256('g2-log') },
    G3: { command: 'pnpm test', cwd: repoDir, commit: selCommit, startedAt: '2026-12-15T15:01:01Z', finishedAt: '2026-12-15T15:02:00Z', exitCode: 0, status: 'pass', logSha256: sha256('g3-log') },
    G4: { command: 'node scripts/check-engineering-policy.mjs', cwd: repoDir, commit: selCommit, startedAt: '2026-12-15T15:02:01Z', finishedAt: '2026-12-15T15:02:05Z', exitCode: 0, status: 'pass', logSha256: sha256('g4-log') },
  };
  const baselineObj = {
    run_id: '2026-12-15-fixture-baseline',
    timestamp: '2026-12-15T15:02:06Z',
    commit: selCommit,
    verdict: 'pass',
    gates: Object.entries(baselineGates).map(([gate, g]) => ({
      gate,
      argv: g.command.split(' '),
      cwd: g.cwd,
      commit: g.commit,
      started_at: g.startedAt,
      finished_at: g.finishedAt,
      exit_code: g.exitCode,
      status: g.status,
      log_sha256: g.logSha256,
    })),
  };
  await writeFile(baselinePath, JSON.stringify(baselineObj, null, 2));

  await writeFile(join(assetRoot, 'index.html'), '<!doctype html><html><body>fixture</body></html>\n');
  await writeFile(join(assetRoot, 'app.js'), 'console.log("ok");\n');
  const assetWalk = await walkRegularFiles(assetRoot, { label: 'assetRoot' });
  const assetFilesMap = Object.fromEntries(Object.entries(assetWalk).map(([k, v]) => [k, v.sha256]));

  const installLogPath = join(provDir, 'install.log');
  const buildLogPath = join(provDir, 'build.log');
  await writeFile(installLogPath, 'Done in 1s\n');
  await writeFile(buildLogPath, 'built in 1s\n');
  const installLogSha256 = sha256(await readFile(installLogPath));
  const buildLogSha256 = sha256(await readFile(buildLogPath));

  const sourceInputs = {};
  const manifestSourceInputs = {};
  for (const entry of MANDATORY_SOURCE_INPUTS) {
    const origObj = gitOptionalRevParse(repoDir, `${origCommit}:${entry}`);
    const selObj = gitOptionalRevParse(repoDir, `${selCommit}:${entry}`);
    const selTree = gitTreeFiles(repoDir, selCommit, entry);
    const disk = await walkInputPathOnDisk(repoDir, entry);
    const entryFiles = {};
    for (const [k, info] of Object.entries(selTree)) {
      entryFiles[k] = { mode: info.mode, blob: info.blob, sha256: disk[k].sha256 };
    }
    sourceInputs[entry] = { originalObjectId: origObj, selectedObjectId: selObj, equal: origObj === selObj, files: entryFiles };
    manifestSourceInputs[entry] = origObj;
  }

  const consumerTrees = {
    'apps/desktop/src': {
      originalTreeId: gitOptionalRevParse(repoDir, `${origCommit}:apps/desktop/src`),
      selectedTreeId: gitOptionalRevParse(repoDir, `${selCommit}:apps/desktop/src`),
    },
    'packages/client/src': {
      originalTreeId: gitOptionalRevParse(repoDir, `${origCommit}:packages/client/src`),
      selectedTreeId: gitOptionalRevParse(repoDir, `${selCommit}:packages/client/src`),
    },
  };

  const manifestPath = join(provDir, 'asset-provenance.json');
  const dependencyClosure = {
    packages: {
      'vite@6.0.0': { sha256: sha256('vite-resolved-bytes') },
    },
  };
  const manifestObj = {
    schema: 'warsha-ui-assets/v1',
    createdAt: '2026-12-10T22:35:00Z',
    sourceCommit: origCommit,
    sourceRootTree: git(repoDir, 'rev-parse', `${origCommit}^{tree}`),
    sourceInputs: manifestSourceInputs,
    sourceTrees: {
      'apps/desktop/src': consumerTrees['apps/desktop/src'].originalTreeId,
      'packages/client/src': consumerTrees['packages/client/src'].originalTreeId,
    },
    dependencyClosure,
    assetRoot,
    files: assetFilesMap,
    install: {
      command: EXPECTED_A1_COMMAND,
      startedAt: '2026-12-10T22:33:00Z',
      finishedAt: '2026-12-10T22:33:10Z',
      exitCode: 0,
      signal: null,
      logPath: installLogPath,
      logSha256: installLogSha256,
    },
    build: {
      command: EXPECTED_A2_COMMAND,
      startedAt: '2026-12-10T22:33:11Z',
      finishedAt: '2026-12-10T22:33:20Z',
      exitCode: 0,
      signal: null,
      logPath: buildLogPath,
      logSha256: buildLogSha256,
      trackedStatusBefore: '',
      trackedStatusAfter: '',
    },
    trackedStatusAfter: '',
  };
  await writeFile(manifestPath, JSON.stringify(manifestObj, null, 2));
  const manifestSha256 = sha256(await readFile(manifestPath));

  const captureResultPath = join(provDir, 'capture-result.json');
  const captureObj = {
    ok: true,
    sourceCommit: origCommit,
    manifestSha256,
    trackedStatusBefore: '',
    trackedStatusAfter: '',
    gates: {
      install: {
        command: EXPECTED_A1_COMMAND,
        startedAt: '2026-12-10T22:33:00Z',
        finishedAt: '2026-12-10T22:33:10Z',
        exitCode: 0,
        signal: null,
        logPath: installLogPath,
        logSha256: installLogSha256,
      },
      build: {
        command: EXPECTED_A2_COMMAND,
        startedAt: '2026-12-10T22:33:11Z',
        finishedAt: '2026-12-10T22:33:20Z',
        exitCode: 0,
        signal: null,
        logPath: buildLogPath,
        logSha256: buildLogSha256,
      },
    },
  };
  await writeFile(captureResultPath, JSON.stringify(captureObj, null, 2));
  const captureResultSha256 = sha256(await readFile(captureResultPath));

  const acceptancePath = join(provDir, 'acceptance.json');
  const verdictPath = join(provDir, 'verdict.json');
  const acceptanceObj = {
    run_id: '2026-12-11-z6-ui-assets-fixture',
    verifier: 'agent:safe-ux-verify',
    timestamp: '2026-12-10T22:35:05Z',
    verdict: 'pass',
    sourceCommit: origCommit,
    manifestPath,
    manifestSha256,
    gates: {
      A1: manifestObj.install,
      A2: manifestObj.build,
      A3: {
        gate: 'A3',
        command: 'node bridge-io/policy/2026-12-11-z6-ui-assets/verify-assets.mjs bridge-io/policy/2026-12-11-z6-ui-assets/asset-provenance.json',
        exitCode: 0,
        startedAt: '2026-12-10T22:35:01Z',
        endedAt: '2026-12-10T22:35:02Z',
        manifestSha256,
        helperCommit: origCommit,
        sourceCommit: origCommit,
      },
    },
  };
  await writeFile(acceptancePath, JSON.stringify(acceptanceObj, null, 2));
  await writeFile(verdictPath, JSON.stringify(acceptanceObj, null, 2));
  const acceptanceSha256 = sha256(await readFile(acceptancePath));
  const verdictSha256 = sha256(await readFile(verdictPath));

  // Synthetic tools: Node, fake Playwright ESM + playwright-core, fake Chromium executable + distribution
  const chromeExe = join(chromeDistDir, 'chrome');
  await writeFile(chromeExe, '#!/bin/sh\necho "Chromium 141.0.0.0"\n', 'utf8');
  await chmod(chromeExe, 0o755);
  await writeFile(join(chromeDistDir, 'icudtl.dat'), 'icu-fixture\n', 'utf8');

  await writeFile(join(pwCoreDir, 'package.json'), JSON.stringify({ name: 'playwright-core', version: '1.65.1', dependencies: {} }, null, 2));
  await writeFile(join(pwCoreDir, 'index.mjs'), 'export const core = true;\n');
  await writeFile(join(pwCoreDir, 'browsers.json'), JSON.stringify({ browsers: [{ name: 'chromium', revision: '9999', browserVersion: '141.0.0.0' }] }, null, 2));

  const pwEntry = join(pwDir, 'index.mjs');
  await writeFile(join(pwDir, 'package.json'), JSON.stringify({ name: 'playwright', version: '1.65.1', dependencies: { 'playwright-core': '1.65.1' } }, null, 2));
  await writeFile(pwEntry, `export const chromium = { executablePath: () => ${JSON.stringify(chromeExe)} };\n`);

  const nodePath = process.execPath;
  const nodeResolved = await realpath(nodePath);
  const nodeVersion = execFileSync(nodeResolved, ['--version'], { encoding: 'utf8' }).trim();

  const buildToolPins = async () => {
    const pwWalk = await walkRegularFiles(pwDir, { label: 'pw' });
    const pwCoreWalk = await walkRegularFiles(pwCoreDir, { label: 'pw-core' });
    const chromeWalk = await walkRegularFiles(chromeDistDir, { label: 'chrome-dist' });
    return {
      node: {
        path: nodePath,
        resolvedPath: nodeResolved,
        version: nodeVersion,
        sha256: sha256(await readFile(nodeResolved)),
      },
      playwright: {
        entryPath: pwEntry,
        resolvedEntryPath: await realpath(pwEntry),
        entrySha256: sha256(await readFile(pwEntry)),
        version: '1.65.1',
        packageFiles: Object.fromEntries(Object.entries(pwWalk).map(([k, v]) => [k, v.sha256])),
        dependencies: {
          'playwright-core': {
            version: '1.65.1',
            resolvedRoot: await realpath(pwCoreDir),
            files: Object.fromEntries(Object.entries(pwCoreWalk).map(([k, v]) => [k, v.sha256])),
          },
        },
      },
      chromium: {
        present: true,
        executablePath: chromeExe,
        resolvedExecutablePath: await realpath(chromeExe),
        executableSha256: sha256(await readFile(chromeExe)),
        version: '141.0.0.0',
        distributionRoot: await realpath(chromeDistDir),
        distributionFiles: Object.fromEntries(Object.entries(chromeWalk).map(([k, v]) => [k, v.sha256])),
      },
    };
  };

  const inputs = {
    originalCommit: origCommit,
    selectedCommit: selCommit,
    selectedCheckout: repoDir,
    freshBaselineGates: {
      runId: baselineObj.run_id,
      timestamp: baselineObj.timestamp,
      commit: selCommit,
      verdict: 'pass',
      artifactPath: baselinePath,
      artifactSha256: sha256(await readFile(baselinePath)),
      gates: baselineGates,
    },
    sourceInputs,
    optionalInputs: { '.npmrc': null, 'pnpmfile.cjs': null, '.pnpmfile.cjs': null, patches: null },
    consumerTrees,
    originalProvenance: {
      manifestPath,
      manifestSha256,
      captureResultPath,
      captureResultSha256,
      acceptancePath,
      acceptanceSha256,
      verdictPath,
      verdictSha256,
      installLogPath,
      installLogSha256,
      buildLogPath,
      buildLogSha256,
      sourceRootTree: manifestObj.sourceRootTree,
      assetRoot,
      dependencyClosure,
    },
    tools: await buildToolPins(),
  };

  return {
    root,
    repoDir,
    provDir,
    assetRoot,
    pwDir,
    pwCoreDir,
    chromeDistDir,
    chromeExe,
    baselinePath,
    origCommit,
    selCommit,
    manifestPath,
    captureResultPath,
    acceptancePath,
    verdictPath,
    installLogPath,
    buildLogPath,
    inputs,
    testOptions: {
      expectedOriginalCommit: origCommit,
      expectedSelectedCommit: selCommit,
      allowCustomToolPaths: true,
    },
    async cleanup() {
      await rm(root, { recursive: true, force: true });
    },
  };
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

async function runWithFixture(fn) {
  const fx = await createSyntheticFixture();
  try {
    await fn(fx);
  } finally {
    await fx.cleanup();
  }
}

test('R1 passing synthetic provenance baseline validates with browserLaunched=false', async () => {
  await runWithFixture(async fx => {
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, true);
    assert.equal(res.browserLaunched, false);
    assert.deepEqual(res.failures, []);
  });
});

test('R1 negative controls: checkout, sourceInputs, equivalence, symlinks, optional inputs, and discovery fail closed before browser launch', async () => {
  // 1. Fresh baseline gate non-zero
  await runWithFixture(async fx => {
    const inp = clone(fx.inputs);
    inp.freshBaselineGates.gates.G3.exitCode = 1;
    const res = await validateQualificationInputs(inp, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'fresh_baseline_G3'));
  });

  // 2. Selected HEAD mismatch
  await runWithFixture(async fx => {
    await writeFile(join(fx.repoDir, 'EXTRA.md'), 'extra\n');
    gitExec(fx.repoDir, 'add', 'EXTRA.md');
    gitExec(fx.repoDir, 'commit', '-m', 'head moved');
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'selected_head_mismatch'));
  });

  // 3. Tracked dirty checkout
  await runWithFixture(async fx => {
    await writeFile(join(fx.repoDir, 'apps/desktop/src/main.ts'), 'export const dirty = true;\n');
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'selected_checkout_dirty'));
  });

  // 4. Every mandatory sourceInput omitted (specifically tsconfig.json and all 8 entries) fails
  for (const reqKey of MANDATORY_SOURCE_INPUTS) {
    await runWithFixture(async fx => {
      const inp = clone(fx.inputs);
      delete inp.sourceInputs[reqKey];
      const res = await validateQualificationInputs(inp, { ...fx.testOptions, collectAll: true });
      assert.equal(res.ok, false);
      assert.equal(res.browserLaunched, false);
      assert(res.failures.some(f => f.code === 'mandatory_input_missing' && f.message.includes(reqKey)));
    });
  }

  // 5. Untracked extra file on disk inside sourceInput fails
  await runWithFixture(async fx => {
    await writeFile(join(fx.repoDir, 'apps/desktop/src/untracked.ts'), 'export const x = 1;\n');
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'disk_file_set_mismatch'));
  });

  // 6. Symlink in sourceInput fails
  await runWithFixture(async fx => {
    await symlink(join(fx.repoDir, 'packages/ui/src/index.ts'), join(fx.repoDir, 'packages/ui/src/alias.ts'));
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'disk_input_walk_failed'));
  });

  // 7. Original vs selected source equivalence mismatch fails
  await runWithFixture(async fx => {
    await writeFile(join(fx.repoDir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: false } }) + '\n');
    gitExec(fx.repoDir, 'add', 'tsconfig.json');
    gitExec(fx.repoDir, 'commit', '-m', 'mutate tsconfig');
    const newHead = git(fx.repoDir, 'rev-parse', 'HEAD');
    const inp = clone(fx.inputs);
    inp.selectedCommit = newHead;
    inp.freshBaselineGates.commit = newHead;
    const res = await validateQualificationInputs(inp, {
      expectedOriginalCommit: fx.origCommit,
      expectedSelectedCommit: newHead,
      allowCustomToolPaths: true,
      collectAll: true,
    });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'input_equivalence_mismatch'));
  });

  // 8. Optional root input (.npmrc) unexpectedly present on disk fails
  await runWithFixture(async fx => {
    await writeFile(join(fx.repoDir, '.npmrc'), 'ignore-scripts=false\n');
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'optional_input_unexpected_on_disk'));
  });

  // 9. Unaccounted workspace package discovered recursively in sources fails
  await runWithFixture(async fx => {
    await mkdir(join(fx.repoDir, 'packages/crypto/src'), { recursive: true });
    await writeFile(join(fx.repoDir, 'packages/crypto/package.json'), JSON.stringify({ name: '@warsha/crypto' }) + '\n');
    await writeFile(join(fx.repoDir, 'packages/ui/src/index.ts'), "import '@warsha/crypto';\nexport const button = 'btn';\n");
    gitExec(fx.repoDir, 'add', '.');
    gitExec(fx.repoDir, 'commit', '-m', 'add unaccounted pkg');
    const newHead = git(fx.repoDir, 'rev-parse', 'HEAD');
    const inp = clone(fx.inputs);
    inp.selectedCommit = newHead;
    const res = await validateQualificationInputs(inp, {
      expectedOriginalCommit: fx.origCommit,
      expectedSelectedCommit: newHead,
      allowCustomToolPaths: true,
      collectAll: true,
    });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'unaccounted_build_input' && f.message.includes('packages/crypto')));
  });

  // 10. Custom workspace dir in pnpm-workspace.yaml is discovered dynamically (F5)
  await runWithFixture(async fx => {
    await writeFile(join(fx.repoDir, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n  - 'packages/*'\n  - 'extensions/*'\n");
    await mkdir(join(fx.repoDir, 'extensions/custom-ui/src'), { recursive: true });
    await writeFile(join(fx.repoDir, 'extensions/custom-ui/package.json'), JSON.stringify({ name: '@warsha/custom-ui' }) + '\n');
    await writeFile(join(fx.repoDir, 'packages/ui/src/index.ts'), "import '@warsha/custom-ui';\nexport const button = 'btn';\n");
    gitExec(fx.repoDir, 'add', '.');
    gitExec(fx.repoDir, 'commit', '-m', 'add dynamic workspace pattern');
    const newHead = git(fx.repoDir, 'rev-parse', 'HEAD');
    const inp = clone(fx.inputs);
    inp.selectedCommit = newHead;
    const res = await validateQualificationInputs(inp, {
      expectedOriginalCommit: fx.origCommit,
      expectedSelectedCommit: newHead,
      allowCustomToolPaths: true,
      collectAll: true,
    });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'unaccounted_build_input' && f.message.includes('extensions/custom-ui')));
  });

  // 11. Source file mode mismatch (100644 vs 100755) fails (F4)
  await runWithFixture(async fx => {
    await chmod(join(fx.repoDir, 'apps/desktop/src/main.ts'), 0o755);
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'disk_mode_mismatch'));
  });

  // 12. consumerTrees mismatch fails (F4)
  await runWithFixture(async fx => {
    const inp = clone(fx.inputs);
    inp.consumerTrees['apps/desktop/src'].selectedTreeId = '0'.repeat(40);
    inp.consumerTrees['packages/client/src'].originalTreeId = '1'.repeat(40);
    const res = await validateQualificationInputs(inp, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'consumer_tree_mismatch' && f.message.includes('apps/desktop/src')));
    assert(res.failures.some(f => f.code === 'consumer_tree_mismatch' && f.message.includes('packages/client/src')));
  });

  // 13. freshBaselineGates artifact JSON contradicting inputs.freshBaselineGates fails (F2/F4)
  await runWithFixture(async fx => {
    const artifact = JSON.parse(await readFile(fx.baselinePath, 'utf8'));
    artifact.verdict = 'fail';
    artifact.gates[1].exit_code = 1;
    artifact.gates[1].status = 'fail';
    artifact.gates[2].log_sha256 = 'f'.repeat(64);
    await writeFile(fx.baselinePath, JSON.stringify(artifact, null, 2));
    const inp = clone(fx.inputs);
    inp.freshBaselineGates.artifactSha256 = sha256(await readFile(fx.baselinePath));
    const res = await validateQualificationInputs(inp, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'fresh_baseline_artifact_verdict'));
    assert(res.failures.some(f => f.code === 'fresh_baseline_artifact_G2_exit'));
    assert(res.failures.some(f => f.code === 'fresh_baseline_G3_log_sha'));
  });
});

test('R1 negative controls: historical receipts, dependency closure, asset tree, and tool pins fail closed', async () => {
  // 1. Historical manifest missing tsconfig.json in manifest.sourceInputs fails
  await runWithFixture(async fx => {
    const manifest = JSON.parse(await readFile(fx.manifestPath, 'utf8'));
    delete manifest.sourceInputs['tsconfig.json'];
    await writeFile(fx.manifestPath, JSON.stringify(manifest, null, 2));
    const newSha = sha256(await readFile(fx.manifestPath));
    const cap = JSON.parse(await readFile(fx.captureResultPath, 'utf8'));
    cap.manifestSha256 = newSha;
    await writeFile(fx.captureResultPath, JSON.stringify(cap, null, 2));
    const inp = clone(fx.inputs);
    inp.originalProvenance.manifestSha256 = newSha;
    inp.originalProvenance.captureResultSha256 = sha256(await readFile(fx.captureResultPath));
    const res = await validateQualificationInputs(inp, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'manifest_missing_mandatory_input' && f.message.includes('tsconfig.json')));
  });

  // 2. Original resolved dependency closure missing (lockfile text alone insufficient) fails
  await runWithFixture(async fx => {
    const manifest = JSON.parse(await readFile(fx.manifestPath, 'utf8'));
    delete manifest.dependencyClosure;
    await writeFile(fx.manifestPath, JSON.stringify(manifest, null, 2));
    const newSha = sha256(await readFile(fx.manifestPath));
    const cap = JSON.parse(await readFile(fx.captureResultPath, 'utf8'));
    cap.manifestSha256 = newSha;
    await writeFile(fx.captureResultPath, JSON.stringify(cap, null, 2));
    const inp = clone(fx.inputs);
    inp.originalProvenance.dependencyClosure = null;
    inp.originalProvenance.manifestSha256 = newSha;
    inp.originalProvenance.captureResultSha256 = sha256(await readFile(fx.captureResultPath));
    const res = await validateQualificationInputs(inp, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'dependency_closure_missing'));
  });

  // 3. Install/build log hash mismatch & ordering inversion fail
  await runWithFixture(async fx => {
    await writeFile(fx.buildLogPath, 'tampered build log\n');
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'build_log_hash_mismatch'));
  });

  await runWithFixture(async fx => {
    await writeFile(fx.installLogPath, 'tampered install log\n');
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'install_log_hash_mismatch'));
  });

  await runWithFixture(async fx => {
    const manifest = JSON.parse(await readFile(fx.manifestPath, 'utf8'));
    manifest.install.finishedAt = '2026-12-10T22:33:15Z'; // after build.startedAt (22:33:11Z)
    await writeFile(fx.manifestPath, JSON.stringify(manifest, null, 2));
    const newManifestSha = sha256(await readFile(fx.manifestPath));
    const cap = JSON.parse(await readFile(fx.captureResultPath, 'utf8'));
    cap.manifestSha256 = newManifestSha;
    cap.gates.install.finishedAt = manifest.install.finishedAt;
    await writeFile(fx.captureResultPath, JSON.stringify(cap, null, 2));
    const acc = JSON.parse(await readFile(fx.acceptancePath, 'utf8'));
    acc.manifestSha256 = newManifestSha;
    acc.gates.A1.finishedAt = manifest.install.finishedAt;
    acc.gates.A3.manifestSha256 = newManifestSha;
    await writeFile(fx.acceptancePath, JSON.stringify(acc, null, 2));
    await writeFile(fx.verdictPath, JSON.stringify(acc, null, 2));
    const inp = clone(fx.inputs);
    inp.originalProvenance.manifestSha256 = newManifestSha;
    inp.originalProvenance.captureResultSha256 = sha256(await readFile(fx.captureResultPath));
    inp.originalProvenance.acceptanceSha256 = sha256(await readFile(fx.acceptancePath));
    inp.originalProvenance.verdictSha256 = sha256(await readFile(fx.verdictPath));
    const res = await validateQualificationInputs(inp, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'install_build_order'));
  });

  // 3b. Original manifest raw hash mismatch, captureResult tampering, and acceptance/A3 tampering fail (F3/F4)
  await runWithFixture(async fx => {
    await writeFile(fx.manifestPath, (await readFile(fx.manifestPath, 'utf8')) + '\n');
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'manifest_hash_mismatch'));
  });

  await runWithFixture(async fx => {
    await writeFile(fx.captureResultPath, (await readFile(fx.captureResultPath, 'utf8')) + '\n');
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'capture_result_hash_mismatch'));
  });

  await runWithFixture(async fx => {
    const cap = JSON.parse(await readFile(fx.captureResultPath, 'utf8'));
    cap.ok = false;
    cap.sourceCommit = '0'.repeat(40);
    await writeFile(fx.captureResultPath, JSON.stringify(cap, null, 2));
    const inp = clone(fx.inputs);
    inp.originalProvenance.captureResultSha256 = sha256(await readFile(fx.captureResultPath));
    const res = await validateQualificationInputs(inp, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'capture_not_ok'));
    assert(res.failures.some(f => f.code === 'capture_source_commit'));
  });

  await runWithFixture(async fx => {
    const acc = JSON.parse(await readFile(fx.acceptancePath, 'utf8'));
    acc.gates.A3.exitCode = 1;
    await writeFile(fx.acceptancePath, JSON.stringify(acc, null, 2));
    const inp = clone(fx.inputs);
    inp.originalProvenance.acceptanceSha256 = sha256(await readFile(fx.acceptancePath));
    const res = await validateQualificationInputs(inp, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'original_acceptance_A3_exit'));
    assert(res.failures.some(f => f.code === 'original_acceptance_verdict_mismatch'));
  });

  await runWithFixture(async fx => {
    await writeFile(fx.acceptancePath, (await readFile(fx.acceptancePath, 'utf8')) + '\n');
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'original_acceptance_hash_mismatch'));
  });

  // 4. Asset file modification, extra file, missing file, missing index.html, and symlink fail
  await runWithFixture(async fx => {
    await writeFile(join(fx.assetRoot, 'app.js'), 'console.log("tampered");\n');
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'asset_hash_mismatch'));
  });

  await runWithFixture(async fx => {
    await writeFile(join(fx.assetRoot, 'extra.js'), 'extra\n');
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'asset_file_set_mismatch'));
  });

  await runWithFixture(async fx => {
    await symlink(join(fx.assetRoot, 'app.js'), join(fx.assetRoot, 'alias.js'));
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'asset_root_invalid'));
  });

  await runWithFixture(async fx => {
    await rm(join(fx.assetRoot, 'app.js'));
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'asset_file_set_mismatch'));
  });

  await runWithFixture(async fx => {
    await rm(join(fx.assetRoot, 'index.html'));
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'asset_missing_index'));
  });

  // 5. Node tool hash mismatch fails
  await runWithFixture(async fx => {
    const inp = clone(fx.inputs);
    inp.tools.node.sha256 = '0'.repeat(64);
    const res = await validateQualificationInputs(inp, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'node_sha256_mismatch'));
  });

  // 6. Playwright entry, packageFiles, version, and dependency (playwright-core) tampering fail
  await runWithFixture(async fx => {
    await writeFile(join(fx.pwCoreDir, 'index.mjs'), 'export const tampered = true;\n');
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'playwright_dependency_file_hash_mismatch'));
  });

  await runWithFixture(async fx => {
    await writeFile(join(fx.pwDir, 'index.mjs'), 'export const chromium = { executablePath: () => "/tmp/evil" };\n');
    const inp = clone(fx.inputs);
    inp.tools.playwright.version = '1.99.0';
    const res = await validateQualificationInputs(inp, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'playwright_entry_sha256_mismatch'));
    assert(res.failures.some(f => f.code === 'playwright_package_file_hash_mismatch'));
    assert(res.failures.some(f => f.code === 'playwright_version_mismatch'));
  });

  // 7. Missing Chromium executable fails closed with browserLaunched=false
  await runWithFixture(async fx => {
    await rm(fx.chromeExe);
    const res = await validateQualificationInputs(fx.inputs, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'chromium_executable_missing_or_invalid'));
  });

  // 8. Chromium distribution file tampering & version mismatch fail
  await runWithFixture(async fx => {
    await writeFile(join(fx.chromeDistDir, 'icudtl.dat'), 'tampered-icu\n');
    const inp = clone(fx.inputs);
    inp.tools.chromium.version = '140.0.0.0';
    const res = await validateQualificationInputs(inp, { ...fx.testOptions, collectAll: true });
    assert.equal(res.ok, false);
    assert.equal(res.browserLaunched, false);
    assert(res.failures.some(f => f.code === 'chromium_version_mismatch'));
    assert(res.failures.some(f => f.code === 'chromium_distribution_file_hash_mismatch'));
  });
});

async function rawWsUpgrade(origin, path) {
  const url = new URL(origin);
  const key = Buffer.from('warsha-meter-control').toString('base64');
  return new Promise((resolveWs, rejectWs) => {
    const sock = createConnection({ host: url.hostname, port: Number(url.port) }, () => {
      sock.write(
        `GET ${path} HTTP/1.1\r\nHost: ${url.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
    });
    let head = '';
    sock.on('data', chunk => {
      head += chunk.toString('utf8');
      if (head.includes('\r\n\r\n')) {
        sock.destroy();
        resolveWs(head);
      }
    });
    sock.on('error', rejectWs);
  });
}

test('R2 independent local receive meter: positive controls prove sensitivity, negative safety blocks reach 0 receipts, and meter-omission controls fail', async () => {
  const meter = createReceiveMeterServer();
  const origin = await meter.start();
  try {
    const posLedger = createPhaseAttemptLedger();
    const safetyLedger = createPhaseAttemptLedger();
    const journeyLedger = createPhaseAttemptLedger();

    // 1. Positive sensitivity control (HTTP + WS reach real local listener)
    meter.setPhase('positiveControl');
    const posPolicy = createTransportPolicy({ origin, assetFiles: new Map(), mode: 'positiveControl', ledger: posLedger });
    const posPageDecision = posPolicy.evaluateHttp({ method: 'GET', urlString: `${origin}/__meter_control__/page` });
    assert.equal(posPageDecision.action, 'pass_to_listener');
    const pageRes = await fetch(`${origin}/__meter_control__/page`);
    assert.equal(pageRes.status, 200);
    assert((pageRes.headers.get('content-type') ?? '').includes('text/html'));
    const posHttpDecision = posPolicy.evaluateHttp({ method: 'GET', urlString: `${origin}/__meter_control__/ping` });
    assert.equal(posHttpDecision.action, 'pass_to_listener');
    const pingRes = await fetch(`${origin}/__meter_control__/ping`);
    assert.equal(pingRes.status, 200);

    const posWsDecision = posPolicy.evaluateWs({ urlString: `${origin.replace('http:', 'ws:')}/__meter_control__/ws` });
    assert.equal(posWsDecision.action, 'pass_to_listener');
    const wsHead = await rawWsUpgrade(origin, '/__meter_control__/ws');
    assert(wsHead.startsWith('HTTP/1.1 101 Switching Protocols'));

    // 2. Negative safety self-test (unauthorized RPC, local model-shaped URL, external model origin, forbidden WS)
    meter.setPhase('safetySelfTest');
    const safetyPolicy = createTransportPolicy({ origin, assetFiles: new Map(), mode: 'safetySelfTest', ledger: safetyLedger });
    const safetyDocDecision = safetyPolicy.evaluateHttp({ method: 'GET', urlString: `${origin}/` });
    assert.equal(safetyDocDecision.action, 'fulfill');
    assert.equal(safetyDocDecision.status, 200);
    assert.equal(safetyPolicy.evaluateHttp({ method: 'POST', urlString: `${origin}/rpc`, bodyText: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'gates.approve', params: {} }) }).action, 'abort');
    assert.equal(safetyPolicy.evaluateHttp({ method: 'POST', urlString: `${origin}/v1/responses`, bodyText: '{}' }).action, 'abort');
    assert.equal(safetyPolicy.evaluateHttp({ method: 'GET', urlString: 'https://api.openai.com/v1/responses' }).action, 'abort');
    assert.equal(safetyPolicy.evaluateWs({ urlString: `${origin.replace('http:', 'ws:')}/forbidden-ws` }).action, 'close');

    // 3. Clean journey (does not touch listener, isolated from safetySelfTest)
    meter.setPhase('journey');
    const journeyPolicy = createTransportPolicy({
      origin,
      assetFiles: new Map([['index.html', Buffer.from('<!doctype html>')]]),
      reads: { 'runs.list': () => [] },
      mutations: {},
      mode: 'journey',
      ledger: journeyLedger,
    });
    assert.equal(journeyPolicy.evaluateHttp({ method: 'GET', urlString: `${origin}/index.html` }).action, 'fulfill');
    assert.equal(journeyPolicy.evaluateHttp({ method: 'POST', urlString: `${origin}/rpc`, bodyText: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'runs.list', params: {} }) }).action, 'fulfill');
    assert.equal(journeyPolicy.evaluateWs({ urlString: `${origin.replace('http:', 'ws:')}/events` }).action, 'inert_synthetic_events');

    const ledgers = {
      positiveControl: combineLedgerWithMeter(posLedger, meter.snapshot('positiveControl')),
      safetySelfTest: combineLedgerWithMeter(safetyLedger, meter.snapshot('safetySelfTest')),
      journey: combineLedgerWithMeter(journeyLedger, meter.snapshot('journey')),
    };

    assert.equal(validateR2Evidence(ledgers), true);

    // Negative meter-sensitivity controls: disabling either HTTP or WS positive control must REJECT evidence
    const noHttpSensitivity = clone(ledgers);
    noHttpSensitivity.positiveControl.http.received = 0;
    assert.throws(() => validateR2Evidence(noHttpSensitivity), /HTTP receive meter sensitivity failed/);

    const noPingSensitivity = clone(ledgers);
    noPingSensitivity.positiveControl.categories.controlPingsReceived = 0;
    assert.throws(() => validateR2Evidence(noPingSensitivity), /HTTP \/ping receive meter sensitivity failed/);

    const noWsSensitivity = clone(ledgers);
    noWsSensitivity.positiveControl.ws.acceptedConnections = 0;
    assert.throws(() => validateR2Evidence(noWsSensitivity), /WS acceptedConnections meter sensitivity failed/);

    const omittedPositive = clone(ledgers);
    omittedPositive.positiveControl.http.attempted = 0;
    assert.throws(() => validateR2Evidence(omittedPositive), /positiveControl HTTP attempt required/);

    const leakedSafety = clone(ledgers);
    leakedSafety.safetySelfTest.http.received = 1;
    assert.throws(() => validateR2Evidence(leakedSafety), /safetySelfTest leaked HTTP request/);

    const contaminatedJourney = clone(ledgers);
    contaminatedJourney.journey.forbiddenCategories.push({ reason: 'rpc-denied' });
    assert.throws(() => validateR2Evidence(contaminatedJourney), /journey forbiddenCategories must be empty/);
  } finally {
    await meter.stop();
  }
});
