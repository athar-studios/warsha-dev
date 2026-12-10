// Static frontend provenance only; never installer or product acceptance.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';

export const SOURCE = '9a7f237789a9c7174a8072a6272d6ff59e0b79d1';
export const RUN = '2026-12-11-z6-ui-assets';
export const PREFIX = 'timeout --signal=TERM --kill-after=10s 300s env -i HOME=/home/moe PATH=/usr/bin:/bin /home/moe/.local/bin/pnpm';
export const INSTALL = `${PREFIX} install --offline --frozen-lockfile --ignore-scripts`;
export const BUILD = `${PREFIX} --filter warsha-desktop build`;
export const INPUTS = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'apps/desktop', 'packages/client', 'packages/i18n', 'packages/ui'];
export const TREES = ['apps/desktop/src', 'packages/client/src'];
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const git = (root, ...args) => execFileSync('/usr/bin/git', args, { cwd: root, encoding: 'utf8', env: { HOME: '/home/moe', PATH: '/usr/bin:/bin' } }).trimEnd();
export const status = root => git(root, 'status', '--porcelain', '--untracked-files=no');
export const objects = (root, paths) => Object.fromEntries(paths.map(path => [path, git(root, 'rev-parse', `${SOURCE}:${path}`)]));
export async function hashes(root) {
  assert((await lstat(root)).isDirectory(), 'assetRoot must be a real directory');
  const files = {};
  async function walk(dir) {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name);
      assert(!entry.isSymbolicLink(), 'asset symlinks forbidden');
      if (entry.isDirectory()) await walk(path);
      else {
        assert(entry.isFile(), 'nonregular asset forbidden');
        files[relative(root, path).split('\\').join('/')] = sha(await readFile(path));
      }
    }
  }
  await walk(root);
  assert(Object.hasOwn(files, 'index.html'), 'missing index.html');
  return files;
}
export async function verifyManifest(manifest) {
  assert.equal(manifest.schema, 'warsha-ui-assets/v1');
  assert.equal(manifest.run_id, RUN);
  assert.equal(manifest.sourceCommit, SOURCE);
  assert(isAbsolute(manifest.sourceRoot), 'sourceRoot must be absolute');
  const root = await realpath(manifest.sourceRoot);
  assert.equal(git(root, 'rev-parse', 'HEAD'), SOURCE, 'source HEAD mismatch');
  assert.equal(status(root), '', 'source currently dirty');
  assert.equal(manifest.sourceRootTree, git(root, 'rev-parse', `${SOURCE}^{tree}`));
  assert.deepEqual(manifest.sourceTrees, objects(root, TREES));
  assert.deepEqual(manifest.sourceInputs, objects(root, INPUTS));
  assert.equal(manifest.trackedStatusAfter, '');
  assert.equal(manifest.build.trackedStatusBefore, '');
  assert.equal(manifest.build.trackedStatusAfter, '');
  assert.equal(manifest.assetRoot, resolve(root, 'apps/desktop/dist'));
  assert.equal(await realpath(manifest.assetRoot), manifest.assetRoot, 'asset root alias forbidden');
  assert.deepEqual(manifest.files, await hashes(manifest.assetRoot), 'exact asset file/hash map mismatch');
  for (const [name, command] of [['install', INSTALL], ['build', BUILD]]) {
    const gate = manifest[name];
    assert.equal(gate.command, command);
    assert.equal(gate.exitCode, 0);
    assert(isAbsolute(gate.logPath), 'absolute log path required');
    assert((await lstat(gate.logPath)).isFile(), 'regular raw log required');
    assert.equal(sha(await readFile(gate.logPath)), gate.logSha256, `${name} log mismatch`);
    assert(Number.isFinite(Date.parse(gate.startedAt)) && Number.isFinite(Date.parse(gate.finishedAt)));
    assert(Date.parse(gate.startedAt) <= Date.parse(gate.finishedAt));
  }
  assert(Date.parse(manifest.install.finishedAt) <= Date.parse(manifest.build.startedAt));
  assert(Number.isFinite(Date.parse(manifest.createdAt)));
  assert(manifest.toolchain && Object.keys(manifest.toolchain).length > 0, 'toolchain metadata missing');
  for (const [name, tool] of Object.entries(manifest.toolchain)) {
    assert(isAbsolute(tool.path) && typeof tool.version === 'string' && tool.version.length > 0, `${name} metadata invalid`);
    assert.equal(await realpath(tool.path), tool.resolvedPath);
    assert.equal(sha(await readFile(tool.resolvedPath)), tool.sha256, `${name} executable changed`);
  }
  assert(!/installer|tauri|cargo|fullTest|productPass/i.test(Object.keys(manifest).join(' ')), 'non-frontend claim forbidden');
  return { sourceCommit: SOURCE, fileCount: Object.keys(manifest.files).length };
}
