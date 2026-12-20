// Frontend asset provenance contract (v2): tsconfig.json + dependencyClosure hardening.
// Node builtins only. Every check fails closed on missing/extra/mismatched bytes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { lstat, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';

export const SOURCE_COMMIT = 'f67788c31b10b59b2d41dd12c3416759d0154df2';
export const SOURCE_ROOT_TREE = 'b779f2b6e1356cc8a7eda08b429f8829da38e338';
export const RUN_ID = '2026-12-15-ui-assets';
export const SCHEMA = 'warsha-ui-assets/v2';
export const SOURCE_TREES = {
  'apps/desktop/src': '1641ba9e11aa16eedb7889f2fd97d0d3d33df212',
  'packages/client/src': '0c6c920f8ced6a23cd24ce0d64ca764fbbd93e40',
};
export const MANDATORY_SOURCE_INPUTS = {
  'package.json': { kind: 'blob', gitObjectId: 'f7cb0c6cb6585c5e4537987da0bbe9c5eb6b07f6' },
  'pnpm-lock.yaml': { kind: 'blob', gitObjectId: '3e55270a31a85326da14ad0bbc5910e3fa695fb2' },
  'pnpm-workspace.yaml': { kind: 'blob', gitObjectId: '163b0ed112b7c7dbf3fe9b8286d973beb2fd9008' },
  'tsconfig.json': { kind: 'blob', gitObjectId: '0a9ca738b9189994643f524998bb0bcdb27d94a5' },
  'apps/desktop': { kind: 'tree', gitObjectId: 'a8d7583aaa93037200e8bf5ff78f0b8f52ed870c' },
  'packages/client': { kind: 'tree', gitObjectId: 'e9d423a907e53e9f5d7dd88860f739c779d615d9' },
  'packages/i18n': { kind: 'tree', gitObjectId: 'a0da21e796526717798017859b2587b5094ed93f' },
  'packages/ui': { kind: 'tree', gitObjectId: '0fc96e7b9249b448bf31fb0383ae8b276d3817d6' },
};
export const OPTIONAL_ROOT_CONFIGS = ['.npmrc', 'pnpmfile.cjs', '.pnpmfile.cjs', 'patches'];
export const WORKSPACE_IMPORTERS = ['apps/desktop', 'packages/client', 'packages/i18n', 'packages/ui'];
export const STORE_DIR = '/home/moe/.local/share/pnpm/store/warsha-ui-assets-f67788c';
export const INSTALL_COMMAND =
  'timeout --signal=TERM --kill-after=10s 300s env -i HOME=/home/moe PATH=/usr/bin:/bin /home/moe/.local/bin/pnpm install --offline --frozen-lockfile --ignore-scripts --store-dir /home/moe/.local/share/pnpm/store/warsha-ui-assets-f67788c';
export const BUILD_COMMAND =
  'timeout --signal=TERM --kill-after=10s 300s env -i HOME=/home/moe PATH=/usr/bin:/bin /home/moe/.local/bin/pnpm --filter warsha-desktop build';
export const FORBIDDEN_CLAIM_RE = /installer|tauri|cargo|fullTest|productPass/i;
const ENV = { HOME: '/home/moe', PATH: '/usr/bin:/bin' };
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const isISO = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s) && Number.isFinite(Date.parse(s));
const byKey = (a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
const sorted = obj => Object.fromEntries(Object.entries(obj).sort(byKey));

export function git(cwd, ...args) {
  return execFileSync('/usr/bin/git', args, { cwd, encoding: 'utf8', env: ENV, maxBuffer: 256 * 1024 * 1024 }).trimEnd();
}
export function gitBytes(cwd, ref) {
  return execFileSync('/usr/bin/git', ['cat-file', 'blob', ref], { cwd, env: ENV, maxBuffer: 256 * 1024 * 1024 });
}
const gitBytesCache = new Map();
export function gitBytesCached(cwd, ref) {
  const key = `${resolve(cwd)}\u0000${ref}`;
  const hit = gitBytesCache.get(key);
  if (hit !== undefined) return hit;
  const bytes = gitBytes(cwd, ref);
  gitBytesCache.set(key, bytes);
  return bytes;
}
export function gitBatchBytes(cwd, refs) {
  const list = refs.filter((r) => typeof r === 'string' && r.length > 0);
  if (list.length === 0) return new Map();
  const input = Buffer.from(list.map((r) => `${r}\n`).join(''));
  const res = spawnSync('/usr/bin/git', ['cat-file', '--batch'], { cwd, env: ENV, input, maxBuffer: 512 * 1024 * 1024 });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`git cat-file --batch failed status=${res.status} ${res.stderr}`);
  const stdout = res.stdout;
  const out = new Map();
  let off = 0;
  for (const ref of list) {
    const nl = stdout.indexOf(10, off);
    if (nl === -1) throw new Error(`git cat-file --batch truncated header for ${ref}`);
    const line = stdout.slice(off, nl).toString('utf8');
    off = nl + 1;
    const parts = line.split(' ');
    if (parts.length === 2 && parts[1] === 'missing') throw new Error(`git object missing: ${ref}`);
    if (parts.length !== 3 || parts[1] !== 'blob') throw new Error(`git cat-file unexpected response for ${ref}: ${line}`);
    const size = Number(parts[2]);
    if (!Number.isInteger(size) || size < 0) throw new Error(`git cat-file bad size for ${ref}`);
    const bytes = stdout.slice(off, off + size);
    out.set(ref, bytes);
    off += size + 1;
  }
  return out;
}
export function lsTree(cwd, ref, pathSpec) {
  const raw = execFileSync('/usr/bin/git', ['ls-tree', '-r', '-z', '--full-tree', ref, '--', pathSpec], { cwd, encoding: 'utf8', env: ENV, maxBuffer: 256 * 1024 * 1024 });
  if (!raw) return [];
  return raw.split('\0').filter(Boolean).map(line => {
    const tab = line.indexOf('\t');
    const [mode = '', type = '', oid = ''] = line.slice(0, tab).split(' ');
    return { mode, type, objectId: oid, path: line.slice(tab + 1) };
  });
}
function modeOf(st) { return Number(st.mode & 0o111) ? '100755' : '100644'; }
const GENERATED_ROOTS = new Set([...WORKSPACE_IMPORTERS.map(p => `${p}/node_modules`), 'apps/desktop/dist']);

export async function walkDisk(root, baseRel) {
  const base = resolve(root, baseRel);
  let stat;
  try { stat = await lstat(base); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  assert(!stat.isSymbolicLink(), `source input must not be symlink: ${baseRel}`);
  if (stat.isFile()) return { single: { path: baseRel, mode: modeOf(stat), bytes: await readFile(base) } };
  assert(stat.isDirectory(), `source input must be file or directory: ${baseRel}`);
  const files = [];
  async function walk(dir) {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      const rel = relative(root, abs).split(sep).join('/');
      if (GENERATED_ROOTS.has(rel)) {
        assert(entry.isDirectory() && !entry.isSymbolicLink(), `generated root must be real directory: ${rel}`);
        continue; // These exact roots are verified separately as dependencies/dist.
      }
      assert(!entry.isSymbolicLink(), `symlink forbidden in source tree: ${entry.name}`);
      if (entry.isDirectory()) await walk(abs);
      else {
        assert(entry.isFile(), `non-regular entry in source tree: ${entry.name}`);
        const st = await lstat(abs);
        files.push({ path: relative(root, abs).split(sep).join('/'), mode: modeOf(st), bytes: await readFile(abs) });
      }
    }
  }
  await walk(base);
  return { files };
}

const inputsCache = new Map();
const toolchainMetadataCache = new Map();
export async function expectedSourceInputs(root) {
  const cached = inputsCache.get(`expected:${root}`);
  if (cached) return cached;
  const promise = computeExpectedSourceInputs(root);
  inputsCache.set(`expected:${root}`, promise);
  const result = await promise;
  inputsCache.set(`expected:${root}`, result);
  return result;
}
async function computeExpectedSourceInputs(root) {
  assert.equal(git(root, 'rev-parse', 'HEAD'), SOURCE_COMMIT, 'source HEAD mismatch');
  assert.equal(git(root, 'rev-parse', `${SOURCE_COMMIT}^{tree}`), SOURCE_ROOT_TREE, 'root tree mismatch');
  const result = {};
  const treeEntries = {};
  for (const [pathSpec, spec] of Object.entries(MANDATORY_SOURCE_INPUTS)) {
    assert.equal(git(root, 'rev-parse', `${SOURCE_COMMIT}:${pathSpec}`), spec.gitObjectId, `git object mismatch for ${pathSpec}`);
    const entries = lsTree(root, SOURCE_COMMIT, pathSpec);
    if (spec.kind === 'blob') {
      assert.equal(entries.length, 1, `blob input entry count for ${pathSpec}`);
      const e = entries[0];
      assert.equal(e.type, 'blob'); assert.equal(e.mode, '100644'); assert.equal(e.objectId, spec.gitObjectId); assert.equal(e.path, pathSpec);
      result[pathSpec] = { kind: 'blob', gitObjectId: spec.gitObjectId, mode: e.mode, sha256: null, path: pathSpec };
    } else {
      assert(entries.length > 0, `tree input empty: ${pathSpec}`);
      const files = {};
      treeEntries[pathSpec] = entries;
      for (const e of entries) {
        assert.equal(e.type, 'blob', `non-blob entry in tree input ${pathSpec}: ${e.path}`);
        assert(['100644', '100755'].includes(e.mode), `unexpected mode ${e.mode} for ${e.path}`);
        files[e.path] = { mode: e.mode, sha256: null };
      }
      result[pathSpec] = { kind: 'tree', gitObjectId: spec.gitObjectId, files: sorted(files) };
    }
  }
  // Single batch read for every blob object (mandatory blobs + tree entries).
  const blobRefs = [];
  for (const [pathSpec, spec] of Object.entries(MANDATORY_SOURCE_INPUTS)) {
    if (spec.kind === 'blob') blobRefs.push(`${SOURCE_COMMIT}:${pathSpec}`);
    else for (const e of treeEntries[pathSpec]) blobRefs.push(`${SOURCE_COMMIT}:${e.path}`);
  }
  const batch = gitBatchBytes(root, blobRefs);
  for (const [pathSpec, spec] of Object.entries(MANDATORY_SOURCE_INPUTS)) {
    if (spec.kind === 'blob') {
      const ref = `${SOURCE_COMMIT}:${pathSpec}`;
      const bytes = batch.get(ref);
      assert(bytes !== undefined, `batch blob missing for ${pathSpec}`);
      result[pathSpec].sha256 = sha256(bytes);
    } else {
      for (const e of treeEntries[pathSpec]) {
        const ref = `${SOURCE_COMMIT}:${e.path}`;
        const bytes = batch.get(ref);
        assert(bytes !== undefined, `batch blob missing for ${e.path}`);
        result[pathSpec].files[e.path].sha256 = sha256(bytes);
      }
    }
  }
  return result;
}

export async function liveSourceInputs(root) {
  return computeLiveSourceInputs(root); // Live bytes must never be cached across validations.
}
async function computeLiveSourceInputs(root) {
  const expected = await expectedSourceInputs(root);
  const result = {};
  for (const [pathSpec, spec] of Object.entries(MANDATORY_SOURCE_INPUTS)) {
    const disk = await walkDisk(root, pathSpec);
    assert(disk, `source input missing on disk: ${pathSpec}`);
    if (spec.kind === 'blob') {
      assert(disk.single, `blob input must be single file: ${pathSpec}`);
      assert.equal(disk.single.mode, '100644', `mode mismatch for ${pathSpec}`);
      result[pathSpec] = { kind: 'blob', gitObjectId: spec.gitObjectId, mode: disk.single.mode, sha256: sha256(disk.single.bytes), path: pathSpec };
    } else {
      const files = {};
      const expFiles = expected[pathSpec].files;
      assert.deepEqual(disk.files.map(f => f.path).sort(), Object.keys(expFiles).sort(), `sourceInput mismatch: file set differs for ${pathSpec}`);
      for (const f of disk.files) {
        assert.equal(expFiles[f.path].mode, f.mode, `sourceInput mismatch: mode differs for ${f.path}`);
        assert.equal(expFiles[f.path].sha256, sha256(f.bytes), `sourceInput mismatch: bytes differ for ${f.path}`);
        files[f.path] = { mode: f.mode, sha256: sha256(f.bytes) };
      }
      result[pathSpec] = { kind: 'tree', gitObjectId: spec.gitObjectId, files: sorted(files) };
    }
  }
  return result;
}

export async function distHashMap(distRoot) {
  const files = {};
  const st = await lstat(distRoot);
  assert(st.isDirectory() && !st.isSymbolicLink(), 'dist root must be a real directory');
  async function walk(dir) {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      assert(!entry.isSymbolicLink(), 'dist symlink forbidden');
      if (entry.isDirectory()) await walk(abs);
      else {
        assert(entry.isFile(), 'dist non-regular file forbidden');
        files[relative(distRoot, abs).split(sep).join('/')] = sha256(await readFile(abs));
      }
    }
  }
  await walk(distRoot);
  assert(Object.hasOwn(files, 'index.html'), 'dist index.html required');
  return sorted(files);
}

// Deliberately restricted YAML parser for the pinned pnpm9 lockfile: mappings,
// scalar lists, quoted keys, and inline mappings. Unknown syntax fails closed.
export function parsePnpmLock(lockBytes) {
  const lines = lockBytes.toString('utf8').split(/\r?\n/).filter(l => l.trim() && !l.trimStart().startsWith('#'));
  const unquote = s => /^(['"]).*\1$/.test(s) ? s.slice(1, -1) : s;
  function scalar(s) {
    if (s.startsWith('{')) {
      assert(s.endsWith('}'), 'unterminated inline map');
      if (s === '{}') return {};
      return Object.fromEntries(s.slice(1, -1).split(/,\s+/).map(part => {
        const m = /^(.+?):\s+(.*)$/.exec(part.trim());
        assert(m, `invalid inline mapping ${part}`);
        return [unquote(m[1]), scalar(m[2])];
      }));
    }
    return unquote(s);
  }
  function block(start, indent) {
    const list = lines[start].trimStart().startsWith('- ');
    const out = list ? [] : {};
    let i = start;
    while (i < lines.length) {
      const line = lines[i];
      const n = line.length - line.trimStart().length;
      if (n < indent) break;
      assert.equal(n, indent, `unexpected YAML indentation: ${line}`);
      const text = line.trim();
      if (list) { assert(text.startsWith('- ')); out.push(scalar(text.slice(2))); i++; continue; }
      const m = /^(.*?):(?:\s+(.*)|$)/.exec(text);
      assert(m, `invalid YAML mapping: ${text}`);
      const key = unquote(m[1]);
      assert(!Object.hasOwn(out, key), `duplicate YAML key ${key}`);
      if (m[2] !== undefined) { out[key] = scalar(m[2]); i++; }
      else {
        i++;
        const nextIndent = i < lines.length ? lines[i].length - lines[i].trimStart().length : 0;
        if (nextIndent > indent) { const parsed = block(i, nextIndent); out[key] = parsed.value; i = parsed.next; }
        else out[key] = {};
      }
    }
    return { value: out, next: i };
  }
  const parsed = block(0, 0).value;
  assert.equal(parsed.lockfileVersion, '9.0');
  for (const [key, pkg] of Object.entries(parsed.packages)) assert(pkg.resolution?.integrity, `missing integrity for ${key}`);
  for (const importer of Object.values(parsed.importers)) {
    for (const bucket of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      for (const dep of Object.values(importer[bucket] ?? {})) assert(dep.specifier && dep.version, 'importer requires nested specifier/version');
    }
  }
  return { lockfileVersion: parsed.lockfileVersion, importers: parsed.importers, packages: parsed.packages, snapshots: parsed.snapshots };
}

export async function nodeModulesMap(buildRoot) {
  const nm = resolve(buildRoot, 'node_modules');
  const files = {};
  const symlinks = {};
  const rootLinks = {};
  const workspaceLinks = {};
  const realRoot = await realpath(buildRoot);
  async function walk(dir, relBase) {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => {
      if (b.isDirectory() && !a.isDirectory()) return -1;
      if (a.isDirectory() && !b.isDirectory()) return 1;
      return a.name.localeCompare(b.name);
    });
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        const target = await readlink(abs);
        const realTarget = await realpath(abs);
        assert(realTarget.startsWith(realRoot + sep), `symlink escapes build root: ${rel} -> ${target}`);
        if (!rel.includes('/')) rootLinks[rel] = target;
        else if (rel.startsWith('.pnpm/')) symlinks[rel] = target;
        else workspaceLinks[rel] = target;
        continue;
      }
      if (entry.isDirectory()) await walk(abs, rel);
      else if (entry.isFile()) files[rel] = sha256(await readFile(abs));
      else throw new Error(`non-regular node_modules entry: ${rel}`);
    }
  }
  try { await walk(nm, ''); } catch (e) { if (e.code === 'ENOENT') throw new Error('node_modules missing after A1'); throw e; }
  for (const workspace of WORKSPACE_IMPORTERS) {
    const path = resolve(buildRoot, workspace, 'node_modules');
    // All declared workspace dependency directories must exist after A1.
    await walk(path, `${workspace}/node_modules`);
  }
  return { files: sorted(files), symlinks: sorted(symlinks), rootLinks: sorted(rootLinks), workspaceLinks: sorted(workspaceLinks) };
}

export function validateGateRecords(install, build) {
  for (const [name, gate] of [['install', install], ['build', build]]) {
    assert(gate && typeof gate === 'object', `${name} gate required`);
    assert.equal(gate.command, name === 'install' ? INSTALL_COMMAND : BUILD_COMMAND);
    assert.equal(gate.exitCode, 0);
    assert.equal(gate.trackedStatusBefore, '', `${name} trackedStatusBefore required clean`);
    assert.equal(gate.trackedStatusAfter, '', `${name} trackedStatusAfter required clean`);
    assert(isISO(gate.startedAt) && isISO(gate.finishedAt), `${name} timestamps required`);
    assert(Date.parse(gate.startedAt) <= Date.parse(gate.finishedAt), `${name} reversed timestamps`);
  }
  assert(Date.parse(install.finishedAt) <= Date.parse(build.startedAt), 'install must finish before build starts');
}

export async function toolchainMetadata(root) {
  const out = {};
  for (const [tool, path] of [['node', '/usr/bin/node'], ['pnpm', '/home/moe/.local/bin/pnpm'], ['tsc', resolve(root, 'apps/desktop/node_modules/.bin/tsc')], ['vite', resolve(root, 'apps/desktop/node_modules/.bin/vite')]]) {
    const resolvedPath = await realpath(path);
    const st = await stat(resolvedPath);
    const key = `${resolvedPath}\u0000${st.size}\u0000${st.mtimeMs}`;
    const hit = toolchainMetadataCache.get(key);
    if (hit) {
      out[tool] = hit;
      continue;
    }
    const entry = { path, resolvedPath, sha256: sha256(await readFile(resolvedPath)) };
    if (tool === 'tsc' || tool === 'vite') {
      const pkgName = tool === 'tsc' ? 'typescript' : 'vite';
      const pkgRoot = await realpath(resolve(root, 'apps/desktop/node_modules', pkgName));
      assert(pkgRoot.startsWith(resolve(root, 'node_modules/.pnpm') + sep), `${tool} package must resolve into .pnpm`);
      const pkgBytes = await readFile(join(pkgRoot, 'package.json'));
      const pkg = JSON.parse(pkgBytes);
      assert.equal(pkg.name, pkgName);
      const lock = parsePnpmLock(gitBytesCached(root, `${SOURCE_COMMIT}:pnpm-lock.yaml`));
      const locked = lock.importers['apps/desktop'].devDependencies[pkgName].version.split('(')[0];
      assert.equal(pkg.version, locked, `${tool} package version differs from desktop lock`);
      const rawBin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.[tool];
      assert(typeof rawBin === 'string' && rawBin.length > 0 && !rawBin.startsWith('/') && !rawBin.includes('\\') && !rawBin.includes('\0'), `${tool} package.json missing valid relative bin`);
      const normBin = posix.normalize(rawBin);
      assert(normBin !== '.' && normBin !== '..' && !normBin.startsWith('../') && !normBin.startsWith('/'), `${tool} bin escapes package root`);
      const targetPath = await realpath(join(pkgRoot, normBin));
      assert(targetPath.startsWith(pkgRoot + sep), `${tool} target escapes package root`);
      if (resolvedPath !== targetPath) {
        const wrapper = await readFile(resolvedPath, 'utf8');
        const codeLines = wrapper.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
        const execLines = codeLines.filter(l => /^exec\s+/.test(l));
        assert(execLines.length > 0, `${tool} wrapper missing exec invocation`);
        const expectedSuffix = `/${pkgName}/${normBin}`;
        for (const line of execLines) {
          const m = /^exec\s+(?:"\$basedir\/node"|"\$\{basedir\}\/node"|\$basedir\/node|"(?:\/usr\/bin\/)?node"|(?:\/usr\/bin\/)?node)\s+(?:"([^"]+)"|'([^']+)'|([^\s#;"']+))(?:\s+"?\$@"?)?$/.exec(line);
          assert(m, `${tool} wrapper misroutes desktop executable`);
          const targetArg = m[1] ?? m[2] ?? m[3];
          const argNorm = posix.normalize(targetArg.replace(/^\$\{?basedir\}?\//, '../'));
          assert(argNorm.endsWith(expectedSuffix), `${tool} wrapper misroutes desktop executable`);
          const candidate = targetArg.startsWith('$basedir/')
            ? resolve(dirname(resolvedPath), targetArg.slice('$basedir/'.length))
            : targetArg.startsWith('${basedir}/')
              ? resolve(dirname(resolvedPath), targetArg.slice('${basedir}/'.length))
              : targetArg;
          assert.equal(await realpath(candidate), targetPath, `${tool} wrapper misroutes desktop executable`);
        }
      }
      entry.targetPath = targetPath;
      entry.targetSha256 = sha256(await readFile(targetPath));
      entry.packageSha256 = sha256(pkgBytes);
      entry.version = pkg.version;
    } else {
      entry.version = execFileSync(path, ['--version'], { encoding: 'utf8', env: ENV, timeout: 30000 }).trim();
    }
    toolchainMetadataCache.set(key, entry);
    out[tool] = entry;
  }
  return out;
}

function forbiddenClaimKeys(obj) {
  // Only manifest claim-bearing keys: top-level fields and gate records. Deep
  // values (e.g. dependency names such as @tauri-apps/* in the lockfile closure)
  // are provenance data, not claims, and must not trip this guard.
  const claimKeySets = [Object.keys(obj)];
  for (const section of ['install', 'build', 'captureResult', 'toolchain']) {
    const v = obj[section];
    if (v && typeof v === 'object') claimKeySets.push(Object.keys(v));
  }
  return claimKeySets.flat().some(k => FORBIDDEN_CLAIM_RE.test(k));
}

export async function verifyManifest(manifest, opts = {}) {
  assert(manifest && typeof manifest === 'object', 'manifest object required');
  assert.equal(manifest.schema, SCHEMA, 'manifest schema must be warsha-ui-assets/v2');
  assert.equal(manifest.run_id, RUN_ID, 'manifest run_id must be 2026-12-15-ui-assets');
  assert.equal(manifest.sourceCommit, SOURCE_COMMIT, 'manifest sourceCommit must equal f67788c31b10b59b2d41dd12c3416759d0154df2');
  for (const f of ['createdAt', 'sourceRoot', 'sourceRootTree', 'sourceTrees', 'sourceInputs', 'optionalConfigPresence', 'dependencyClosure', 'assetRoot', 'files', 'trackedStatusBefore', 'trackedStatusAfter', 'toolchain', 'install', 'build', 'captureResult']) {
    assert(Object.hasOwn(manifest, f), `manifest missing required field: ${f}`);
  }
  assert(isISO(manifest.createdAt), 'manifest createdAt must be ISO UTC');
  assert.equal(typeof manifest.sourceRoot, 'string', 'sourceRoot string required');
  assert.equal(resolve(manifest.sourceRoot), manifest.sourceRoot, 'sourceRoot must be absolute canonical');
  const root = await realpath(manifest.sourceRoot);
  assert.equal(git(root, 'rev-parse', 'HEAD'), SOURCE_COMMIT, 'sourceRoot HEAD must be exact source commit');
  assert.equal(manifest.sourceRootTree, SOURCE_ROOT_TREE, 'manifest sourceRootTree mismatch');
  assert.equal(git(root, 'rev-parse', `${SOURCE_COMMIT}^{tree}`), SOURCE_ROOT_TREE, 'root tree mismatch in git');
  assert.equal(git(root, 'status', '--porcelain', '--untracked-files=no'), '', 'tracked status must be empty');
  assert.equal(manifest.trackedStatusBefore, '', 'manifest trackedStatusBefore must be empty');
  assert.equal(manifest.trackedStatusAfter, '', 'manifest trackedStatusAfter must be empty');
  assert.deepEqual(manifest.sourceTrees, SOURCE_TREES, 'sourceTrees must match frozen PLAN.v2.json');
  const expected = await expectedSourceInputs(root);
  const live = await liveSourceInputs(root);
  assert.deepEqual(live, expected, 'live sourceInputs must equal git expected map');
  assert.deepEqual(manifest.sourceInputs, expected, 'manifest sourceInputs must match git tree objects');
  const presence = {};
  for (const name of OPTIONAL_ROOT_CONFIGS) { try { await lstat(resolve(root, name)); presence[name] = true; } catch { presence[name] = false; } }
  assert.deepEqual(manifest.optionalConfigPresence, presence, 'optionalConfigPresence mismatch');
  assert(OPTIONAL_ROOT_CONFIGS.every(n => presence[n] === false), 'unexpected optional config present at source');

  const dc = manifest.dependencyClosure;
  for (const f of ['storeDir', 'lockfileSha256', 'lockfileVersion', 'importers', 'packages', 'snapshots', 'nodeModules']) assert(Object.hasOwn(dc, f), `dependencyClosure missing ${f}`);
  assert(isNonempty(dc.importers) && isNonempty(dc.packages) && isNonempty(dc.snapshots) && isNonempty(dc.nodeModules), 'dependencyClosure must be non-empty');
  const lockBytes = gitBytes(root, `${SOURCE_COMMIT}:pnpm-lock.yaml`);
  assert.equal(dc.storeDir, STORE_DIR, 'dependencyClosure storeDir must be pnpm store warsha-ui-assets-f67788c');
  assert.equal(dc.lockfileSha256, sha256(lockBytes), 'lockfile SHA256 mismatch');
  assert.equal(dc.lockfileVersion, '9.0', 'manifest lockfileVersion must be 9.0');
  const parsed = parsePnpmLock(lockBytes);
  assert.equal(parsed.lockfileVersion, '9.0', 'lockfileVersion must be 9.0');
  assert.deepEqual(dc.importers, parsed.importers, 'dependencyClosure importers must equal parsed lockfile');
  assert.deepEqual(dc.packages, parsed.packages, 'dependencyClosure packages must equal parsed lockfile resolution/integrity');
  assert.deepEqual(dc.snapshots, parsed.snapshots, 'dependencyClosure snapshots must equal parsed lockfile');
  for (const imp of WORKSPACE_IMPORTERS) assert(dc.importers[imp], `workspace importer missing in closure: ${imp}`);
  let nmExists = true;
  try { await lstat(resolve(root, 'node_modules')); } catch { nmExists = false; }
  if (opts.allowMissingNodeModules && !nmExists) {
    assert(dc.nodeModules && typeof dc.nodeModules === 'object', 'dependencyClosure.nodeModules object required');
  } else {
    const liveNM = await nodeModulesMap(root);
    assert.deepEqual(dc.nodeModules, liveNM, 'nodeModules map mismatch: .pnpm tree/symlinks differ');
  }

  const expectedAssetRoot = opts.assetRoot ?? resolve(root, 'apps/desktop/dist');
  assert.equal(manifest.assetRoot, expectedAssetRoot, 'assetRoot must be realpath(<BUILD_DIR>/apps/desktop/dist)');
  const liveFiles = await distHashMap(opts.assetRoot ?? manifest.assetRoot);
  assert.deepEqual(manifest.files, liveFiles, 'manifest files must equal distHashMap');

  for (const name of ['install', 'build']) {
    const g = manifest[name];
    assert(g && typeof g === 'object', `${name} gate record required`);
    assert.equal(g.command, name === 'install' ? INSTALL_COMMAND : BUILD_COMMAND, `${name} command must equal frozen gate`);
    assert.equal(g.exitCode, 0, `${name} exitCode must be 0`);
    assert.equal(typeof g.logPath, 'string', `${name} logPath required`);
    assert(g.logPath.length > 0, `${name} logPath required`);
    assert.equal(resolve(g.logPath), g.logPath, `${name} logPath must be absolute`);
    const logBytes = await readFile(await realpath(g.logPath));
    assert.equal(g.logSha256, sha256(logBytes), `${name} logSha256 mismatch`);
    assert(isISO(g.startedAt) && isISO(g.finishedAt), `${name} gate timestamps ISO required`);
  }
  validateGateRecords(manifest.install, manifest.build);
  assert(Date.parse(manifest.install.finishedAt) <= Date.parse(manifest.build.startedAt), 'install must finish before build starts');
  assert.equal(manifest.build.trackedStatusBefore, '', 'build trackedStatusBefore empty');
  assert.equal(manifest.build.trackedStatusAfter, '', 'build trackedStatusAfter empty');

  const cr = manifest.captureResult;
  assert.equal(typeof cr.path, 'string', 'captureResult.path string required');
  assert.equal(resolve(cr.path), cr.path, 'captureResult.path must be absolute');
  const crBytes = await readFile(await realpath(cr.path));
  assert.equal(cr.sha256, sha256(crBytes), 'captureResult sha256 mismatch');
  const parsedCR = JSON.parse(crBytes.toString('utf8'));
  assert.equal(parsedCR.run_id, RUN_ID, 'capture receipt run_id mismatch');
  assert.equal(parsedCR.sourceCommit, SOURCE_COMMIT, 'capture receipt sourceCommit mismatch');
  assert.equal(parsedCR.ok, true, 'capture receipt ok must be true');

  assert.deepEqual(manifest.toolchain, await toolchainMetadata(root), 'toolchain must bind exact desktop tools, versions, wrappers and targets');
  assert(!forbiddenClaimKeys(manifest), 'forbidden installer/product claim keys present');
  return { sourceCommit: SOURCE_COMMIT, fileCount: Object.keys(manifest.files).length, manifestSha256: sha256(Buffer.from(JSON.stringify(manifest))) };
}
function isNonempty(o) { return o && typeof o === 'object' && Object.keys(o).length > 0; }
