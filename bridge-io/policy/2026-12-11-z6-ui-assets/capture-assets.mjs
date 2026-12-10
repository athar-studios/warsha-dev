// Run once in a NEW evidence directory. On any failure preserve outputs and stop.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, mkdir, open, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { SOURCE, RUN, INSTALL, BUILD, INPUTS, TREES, sha, git, status, objects, hashes } from './asset-contract.mjs';

const env = { HOME: '/home/moe', PATH: '/usr/bin:/bin' };
const now = () => new Date().toISOString();
const root = resolve(process.argv[2] ?? '.');
const output = resolve(process.argv[3] ?? '');
const record = { run_id: RUN, sourceCommit: SOURCE, startedAt: now(), root, output, gates: {} };
let ownsOutput = false;
try {
  assert(process.argv.length === 4, 'usage: node capture-assets.mjs CLEAN_BUILD_ROOT NEW_EVIDENCE_DIR');
  assert.equal(git(root, 'rev-parse', 'HEAD'), SOURCE);
  assert.equal(status(root), '');
  record.trackedStatusBefore = '';
  const assetRoot = join(root, 'apps/desktop/dist');
  await assert.rejects(access(assetRoot), { code: 'ENOENT' }); // never reuse existing dist
  await mkdir(output, { recursive: false }); // exclusive, parent must exist
  ownsOutput = true;
  const toolchain = {};
  for (const [name, path] of [['node', '/usr/bin/node'], ['pnpm', '/home/moe/.local/bin/pnpm']]) {
    const resolvedPath = await realpath(path);
    const probe = spawnSync('/usr/bin/timeout', ['--signal=TERM', '--kill-after=10s', '30s', '/usr/bin/env', '-i', 'HOME=/home/moe', 'PATH=/usr/bin:/bin', path, '--version'], { cwd: root, env });
    await writeFile(join(output, `${name}-version.log`), Buffer.concat([probe.stdout ?? Buffer.alloc(0), probe.stderr ?? Buffer.alloc(0)]), { flag: 'wx' });
    assert.equal(probe.status, 0, `${name} version prerequisite failed (no build attempted)`);
    toolchain[name] = { path, resolvedPath, sha256: sha(await readFile(resolvedPath)), version: probe.stdout.toString().trim() };
  }
  for (const [name, command] of [['install', INSTALL], ['build', BUILD]]) {
    const logPath = join(output, `${name}.log`);
    const log = await open(logPath, 'wx');
    const startedAt = now();
    let result;
    try { result = spawnSync('/bin/sh', ['-c', command], { cwd: root, env, stdio: ['ignore', log.fd, log.fd] }); }
    finally { await log.close(); }
    record.gates[name] = { command, logPath, logSha256: sha(await readFile(logPath)), exitCode: result.status, signal: result.signal, startedAt, finishedAt: now() };
    assert.equal(result.status, 0, `${name} failed; STOP, no retry or fallback`);
  }
  assert.equal(status(root), '', 'tracked edits after build');
  const manifest = {
    schema: 'warsha-ui-assets/v1', run_id: RUN, createdAt: now(), sourceCommit: SOURCE,
    sourceRoot: await realpath(root), sourceRootTree: git(root, 'rev-parse', `${SOURCE}^{tree}`),
    sourceTrees: objects(root, TREES), sourceInputs: objects(root, INPUTS),
    assetRoot, files: await hashes(assetRoot), trackedStatusAfter: '', toolchain,
    install: record.gates.install, build: { ...record.gates.build, trackedStatusBefore: '', trackedStatusAfter: '' },
  };
  const bytes = `${JSON.stringify(manifest, null, 2)}\n`;
  await writeFile(join(output, 'asset-provenance.json'), bytes, { flag: 'wx' });
  record.manifestSha256 = sha(bytes);
  record.ok = true;
} catch (error) {
  record.ok = false;
  record.error = error.message;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  record.finishedAt = now();
  record.trackedStatusAfter = status(root);
  // If exclusive directory creation failed, never overwrite another run's receipt.
  if (ownsOutput) await writeFile(join(output, 'capture-result.json'), `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
