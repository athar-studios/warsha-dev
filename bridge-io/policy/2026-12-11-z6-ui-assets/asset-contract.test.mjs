import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashes, sha, verifyManifest, SOURCE, INSTALL, BUILD } from './asset-contract.mjs';

test('recursive map covers exact bytes, including empty and nested files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'warsha-assets-test-'));
  try {
    await mkdir(join(root, 'assets'));
    await writeFile(join(root, 'index.html'), '<html>fixture</html>');
    await writeFile(join(root, 'assets/empty'), '');
    assert.deepEqual(await hashes(root), { 'assets/empty': sha(''), 'index.html': sha('<html>fixture</html>') });
  } finally { await rm(root, { recursive: true }); } // exact mkdtemp-owned test directory
});

test('missing index and symbolic links fail closed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'warsha-assets-test-'));
  try {
    await assert.rejects(hashes(root), /missing index/);
    await writeFile(join(root, 'index.html'), 'fixture');
    await symlink(join(root, 'index.html'), join(root, 'alias'));
    await assert.rejects(hashes(root), /symlinks forbidden/);
  } finally { await rm(root, { recursive: true }); }
});

test('contract pins source and build commands without online fallback', async () => {
  assert.equal(SOURCE, '9a7f237789a9c7174a8072a6272d6ff59e0b79d1');
  assert(INSTALL.endsWith('install --offline --frozen-lockfile --ignore-scripts'));
  assert(BUILD.endsWith('--filter warsha-desktop build'));
  await assert.rejects(verifyManifest({ schema: 'wrong' }));
  await assert.rejects(verifyManifest({ schema: 'warsha-ui-assets/v1', run_id: '2026-12-11-z6-ui-assets', sourceCommit: 'stale' }));
});
