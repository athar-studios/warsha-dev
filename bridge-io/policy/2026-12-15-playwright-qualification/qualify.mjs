// Isolated EN/AR UI qualification runner & provenance preflight (2026-12-15-playwright-qualification).
// Enforces PLAN.v2.md R1/R2/R3. Fixture UI only: no daemon, real models, builds, installs, or product approvals.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, lstat, mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const RUN_ID = '2026-12-15-playwright-qualification';
export const EXPECTED_ORIGINAL_COMMIT = '9a7f237789a9c7174a8072a6272d6ff59e0b79d1';
export const EXPECTED_SELECTED_COMMIT = 'f67788c31b10b59b2d41dd12c3416759d0154df2';
export const EXPECTED_NODE_PATH = '/usr/bin/node';
export const EXPECTED_PLAYWRIGHT_ENTRY = '/home/moe/tools/playwright-ux/node_modules/playwright/index.mjs';
export const EXPECTED_A1_COMMAND = 'timeout --signal=TERM --kill-after=10s 300s env -i HOME=/home/moe PATH=/usr/bin:/bin /home/moe/.local/bin/pnpm install --offline --frozen-lockfile --ignore-scripts';
export const EXPECTED_A2_COMMAND = 'timeout --signal=TERM --kill-after=10s 300s env -i HOME=/home/moe PATH=/usr/bin:/bin /home/moe/.local/bin/pnpm --filter warsha-desktop build';
export const MANDATORY_SOURCE_INPUTS = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.json',
  'apps/desktop',
  'packages/client',
  'packages/i18n',
  'packages/ui',
];
export const OPTIONAL_SOURCE_INPUTS = ['.npmrc', 'pnpmfile.cjs', '.pnpmfile.cjs', 'patches'];
export const CONSUMER_SRC_TREES = ['apps/desktop/src', 'packages/client/src'];
const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function git(cwd, ...args) {
  return execFileSync('/usr/bin/git', args, {
    cwd,
    encoding: 'utf8',
    env: { HOME: process.env.HOME ?? '/home/moe', PATH: '/usr/bin:/bin' },
  }).trimEnd();
}

export function gitOptionalRevParse(cwd, spec) {
  try {
    return execFileSync('/usr/bin/git', ['rev-parse', spec], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { HOME: process.env.HOME ?? '/home/moe', PATH: '/usr/bin:/bin' },
    }).trimEnd();
  } catch {
    return null;
  }
}

export function gitTreeFiles(cwd, commit, entryPath) {
  const out = git(cwd, 'ls-tree', '-r', '-z', commit, '--', entryPath);
  const files = {};
  if (!out) return files;
  for (const record of out.split('\0')) {
    if (!record) continue;
    const tabIdx = record.indexOf('\t');
    assert(tabIdx > 0, `Malformed ls-tree record: ${record}`);
    const meta = record.slice(0, tabIdx).split(' ');
    const filePath = record.slice(tabIdx + 1);
    const mode = meta[0];
    const type = meta[1];
    const blob = meta[2];
    if (type === 'commit') throw new Error(`Git submodule forbidden in source input: ${filePath}`);
    if (mode === '120000') throw new Error(`Git symlink forbidden in source input: ${filePath}`);
    assert(type === 'blob', `Unexpected git object type ${type} for ${filePath}`);
    files[filePath] = { mode, blob };
  }
  return files;
}

export async function walkRegularFiles(rootDir, { label = 'tree' } = {}) {
  const rootStat = await lstat(rootDir);
  assert(!rootStat.isSymbolicLink(), `${label} root must not be a symlink: ${rootDir}`);
  assert(rootStat.isDirectory(), `${label} root must be a real directory: ${rootDir}`);
  const resolved = await realpath(rootDir);
  assert.equal(resolved, rootDir, `${label} root alias/symlink forbidden: ${rootDir}`);
  const files = {};
  async function walk(dir) {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      assert(!entry.isSymbolicLink(), `Symlink forbidden in ${label}: ${fullPath}`);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else {
        assert(entry.isFile(), `Non-regular file forbidden in ${label}: ${fullPath}`);
        const st = await lstat(fullPath);
        const rel = relative(rootDir, fullPath).split('\\').join('/');
        files[rel] = {
          sha256: sha256(await readFile(fullPath)),
          mode: (st.mode & 0o111) !== 0 ? '100755' : '100644',
        };
      }
    }
  }
  await walk(rootDir);
  return files;
}

export async function walkInputPathOnDisk(checkoutRoot, entryPath) {
  const fullPath = join(checkoutRoot, entryPath);
  const st = await lstat(fullPath);
  assert(!st.isSymbolicLink(), `Source symlink forbidden: ${entryPath}`);
  const files = {};
  if (st.isFile()) {
    files[entryPath] = {
      sha256: sha256(await readFile(fullPath)),
      mode: (st.mode & 0o111) !== 0 ? '100755' : '100644',
    };
    return files;
  }
  assert(st.isDirectory(), `Source input must be regular file or directory: ${entryPath}`);
  async function walk(dir) {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
      const abs = join(dir, entry.name);
      assert(!entry.isSymbolicLink(), `Source symlink forbidden: ${relative(checkoutRoot, abs)}`);
      if (entry.isDirectory()) {
        await walk(abs);
      } else {
        assert(entry.isFile(), `Non-regular source file forbidden: ${relative(checkoutRoot, abs)}`);
        const est = await lstat(abs);
        const rel = relative(checkoutRoot, abs).split('\\').join('/');
        files[rel] = {
          sha256: sha256(await readFile(abs)),
          mode: (est.mode & 0o111) !== 0 ? '100755' : '100644',
        };
      }
    }
  }
  await walk(fullPath);
  return files;
}

function stripJsonComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
}

export async function discoverBuildInputs(checkoutRoot) {
  const discovered = new Set();
  const workspaceYamlPath = join(checkoutRoot, 'pnpm-workspace.yaml');
  const workspacePkgs = new Map();
  const workspacePatterns = [];
  try {
    const yamlText = await readFile(workspaceYamlPath, 'utf8');
    for (const rawLine of yamlText.split(/\r?\n/)) {
      const line = rawLine.replace(/#.*$/, '').trim();
      const m = line.match(/^-\s*['"]?([^'"]+)['"]?$/);
      if (m && !m[1].startsWith('!')) workspacePatterns.push(m[1].replace(/\/+$/, ''));
    }
  } catch {
    // Checked later by mandatory sourceInputs.
  }

  const candidatePkgDirs = new Set();
  for (const pattern of workspacePatterns) {
    if (pattern.endsWith('/*')) {
      const parentRel = pattern.slice(0, -2);
      try {
        const entries = await readdir(join(checkoutRoot, parentRel), { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory() && !entry.name.startsWith('.')) {
            candidatePkgDirs.add(`${parentRel}/${entry.name}`);
          }
        }
      } catch {
        // Ignore absent parent directory.
      }
    } else if (!pattern.includes('*')) {
      candidatePkgDirs.add(pattern);
    }
  }

  for (const pkgRel of candidatePkgDirs) {
    const pkgJsonPath = join(checkoutRoot, pkgRel, 'package.json');
    try {
      const pkg = JSON.parse(await readFile(pkgJsonPath, 'utf8'));
      if (pkg?.name) workspacePkgs.set(pkg.name, pkgRel);
    } catch {
      // Ignore directory without package.json.
    }
  }

  const visitedTsconfig = new Set();
  async function visitTsconfig(relPath) {
    if (visitedTsconfig.has(relPath)) return;
    visitedTsconfig.add(relPath);
    const abs = join(checkoutRoot, relPath);
    let parsed;
    try {
      parsed = JSON.parse(stripJsonComments(await readFile(abs, 'utf8')));
    } catch {
      return;
    }
    if (typeof parsed.extends === 'string' && parsed.extends.startsWith('.')) {
      const target = relative(checkoutRoot, resolve(dirname(abs), parsed.extends)).split('\\').join('/');
      discovered.add(target);
      await visitTsconfig(target);
    }
  }

  for (const cfg of ['tsconfig.json', 'apps/desktop/tsconfig.json', 'packages/client/tsconfig.json', 'packages/i18n/tsconfig.json', 'packages/ui/tsconfig.json']) {
    await visitTsconfig(cfg);
  }

  const visitedPkgs = new Set();
  async function visitWorkspacePkg(pkgRel) {
    if (visitedPkgs.has(pkgRel)) return;
    visitedPkgs.add(pkgRel);
    discovered.add(pkgRel);
    const pkgJsonPath = join(checkoutRoot, pkgRel, 'package.json');
    let pkg;
    try {
      pkg = JSON.parse(await readFile(pkgJsonPath, 'utf8'));
    } catch {
      return;
    }
    for (const depMap of [pkg.dependencies, pkg.peerDependencies]) {
      if (!depMap || typeof depMap !== 'object') continue;
      for (const [depName, spec] of Object.entries(depMap)) {
        if (String(spec).startsWith('workspace:') && workspacePkgs.has(depName)) {
          await visitWorkspacePkg(workspacePkgs.get(depName));
        }
      }
    }
  }
  await visitWorkspacePkg('apps/desktop');

  try {
    const viteCfg = await readFile(join(checkoutRoot, 'apps/desktop/vite.config.ts'), 'utf8');
    for (const m of viteCfg.matchAll(/['"]([^'"]+)['"]/g)) {
      const val = m[1];
      if (workspacePkgs.has(val)) discovered.add(workspacePkgs.get(val));
      if (val.startsWith('../') || val.startsWith('./')) {
        const relTarget = relative(checkoutRoot, resolve(checkoutRoot, 'apps/desktop', val)).split('\\').join('/');
        if (!relTarget.startsWith('..')) {
          const top = relTarget.split('/').slice(0, 2).join('/');
          if (top.startsWith('packages/') || top.startsWith('apps/')) discovered.add(top);
        }
      }
    }
  } catch {
    // Missing vite.config.ts caught by source tree checks.
  }

  async function scanBuildSources(dirRel) {
    const absDir = join(checkoutRoot, dirRel);
    let entries;
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      const rel = `${dirRel}/${entry.name}`;
      if (entry.isDirectory()) {
        await scanBuildSources(rel);
      } else if (entry.isFile() && /\.(?:ts|tsx|mts|cts|js|mjs|cjs|css)$/.test(entry.name) && !/\.(?:test|spec|stories)\./.test(entry.name)) {
        const text = await readFile(join(checkoutRoot, rel), 'utf8');
        for (const m of text.matchAll(/(?:from|import)\s*['"](@warsha\/[^/'"]+)['"]|@import\s+['"](@warsha\/[^/'"]+)/g)) {
          const pkgName = m[1] ?? m[2];
          if (pkgName && workspacePkgs.has(pkgName)) {
            discovered.add(workspacePkgs.get(pkgName));
          }
        }
      }
    }
  }
  const scannedSrcPkgs = new Set();
  while (true) {
    const pending = [...discovered].filter(pkgRel => !scannedSrcPkgs.has(pkgRel));
    if (pending.length === 0) break;
    for (const pkgRel of pending) {
      scannedSrcPkgs.add(pkgRel);
      await scanBuildSources(`${pkgRel}/src`);
    }
  }

  return [...discovered].sort();
}

async function findInstalledPackageDir(fromPkgRoot, depName) {
  let current = fromPkgRoot;
  while (true) {
    const candidate = join(current, 'node_modules', ...depName.split('/'));
    try {
      const st = await lstat(candidate);
      if (st.isDirectory() || st.isSymbolicLink()) return await realpath(candidate);
    } catch {
      // walk up
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

export async function validateQualificationInputs(inputs, options = {}) {
  const expectedOriginalCommit = options.expectedOriginalCommit ?? EXPECTED_ORIGINAL_COMMIT;
  const expectedSelectedCommit = options.expectedSelectedCommit ?? EXPECTED_SELECTED_COMMIT;
  const expectedNodePath = options.expectedNodePath ?? EXPECTED_NODE_PATH;
  const expectedPlaywrightEntry = options.expectedPlaywrightEntry ?? EXPECTED_PLAYWRIGHT_ENTRY;
  const collectAll = Boolean(options.collectAll);
  const failures = [];
  const recordFailure = (code, message) => {
    failures.push({ code, message });
    if (!collectAll) {
      throw new Error(`PREREQUISITE [${code}]: ${message}`);
    }
  };

  const check = (cond, code, message) => {
    if (!cond) recordFailure(code, message);
    return Boolean(cond);
  };

  if (!inputs || typeof inputs !== 'object') {
    recordFailure('inputs_invalid', 'inputs.json must be a JSON object');
    return { ok: false, browserLaunched: false, failures };
  }

  // 1. Fresh baseline gate references bound to exact selectedCommit
  const baseline = inputs.freshBaselineGates;
  if (check(baseline && typeof baseline === 'object', 'fresh_baseline_missing', 'freshBaselineGates missing')) {
    check(baseline.commit === expectedSelectedCommit, 'fresh_baseline_commit', 'freshBaselineGates.commit mismatch');
    check(baseline.verdict === 'pass', 'fresh_baseline_verdict', 'freshBaselineGates.verdict must be pass');
    check(
      typeof baseline.artifactPath === 'string' && isAbsolute(baseline.artifactPath),
      'fresh_baseline_path',
      'freshBaselineGates.artifactPath must be absolute',
    );
    let artifact = null;
    if (typeof baseline.artifactPath === 'string' && isAbsolute(baseline.artifactPath)) {
      try {
        const artifactBytes = await readFile(baseline.artifactPath);
        check(sha256(artifactBytes) === baseline.artifactSha256, 'fresh_baseline_sha256', 'freshBaselineGates.artifactSha256 mismatch');
        artifact = JSON.parse(artifactBytes.toString('utf8'));
      } catch {
        recordFailure('fresh_baseline_unreadable', `freshBaselineGates artifact unreadable: ${baseline.artifactPath}`);
      }
    }
    if (artifact && typeof artifact === 'object') {
      check(artifact.commit === expectedSelectedCommit && artifact.commit === baseline.commit, 'fresh_baseline_artifact_commit', 'freshBaselineGates artifact commit mismatch');
      check(artifact.verdict === 'pass' && artifact.verdict === baseline.verdict, 'fresh_baseline_artifact_verdict', 'freshBaselineGates artifact verdict mismatch');
      if (baseline.runId !== undefined) {
        check(artifact.run_id === baseline.runId, 'fresh_baseline_run_id', 'freshBaselineGates.runId mismatch');
      }
      if (baseline.timestamp !== undefined) {
        check(artifact.timestamp === baseline.timestamp, 'fresh_baseline_timestamp', 'freshBaselineGates.timestamp mismatch');
      }
      const artifactGates = Array.isArray(artifact.gates)
        ? Object.fromEntries(artifact.gates.filter(g => g && typeof g.gate === 'string').map(g => [g.gate, g]))
        : artifact.gates;
      if (check(artifactGates && typeof artifactGates === 'object', 'fresh_baseline_artifact_gates', 'freshBaselineGates artifact gates missing')) {
        for (const gateName of ['G1', 'G2', 'G3', 'G4']) {
          const ag = artifactGates[gateName];
          const bg = baseline.gates?.[gateName];
          if (!check(ag && typeof ag === 'object', `fresh_baseline_artifact_${gateName}_missing`, `freshBaselineGates artifact missing ${gateName}`)) continue;
          check(ag.exit_code === 0, `fresh_baseline_artifact_${gateName}_exit`, `freshBaselineGates artifact ${gateName}.exit_code must be 0`);
          check((ag.status ?? 'pass') === 'pass', `fresh_baseline_artifact_${gateName}_status`, `freshBaselineGates artifact ${gateName}.status must be pass`);
          if (ag.commit !== undefined) {
            check(ag.commit === expectedSelectedCommit, `fresh_baseline_artifact_${gateName}_commit`, `freshBaselineGates artifact ${gateName}.commit mismatch`);
          }
          if (bg && typeof bg === 'object') {
            if (bg.status !== undefined) check(ag.status === bg.status, `fresh_baseline_${gateName}_status`, `freshBaselineGates.${gateName}.status mismatch`);
            if (bg.logSha256 !== undefined || ag.log_sha256 !== undefined) {
              check(
                typeof ag.log_sha256 === 'string' && ag.log_sha256.length === 64 && ag.log_sha256 === bg.logSha256,
                `fresh_baseline_${gateName}_log_sha`,
                `freshBaselineGates.${gateName}.logSha256 mismatch`,
              );
            }
            if (bg.command !== undefined && Array.isArray(ag.argv)) {
              check(ag.argv.join(' ') === bg.command, `fresh_baseline_${gateName}_cmd`, `freshBaselineGates.${gateName}.command mismatch`);
            }
            if (bg.startedAt !== undefined) check(ag.started_at === bg.startedAt, `fresh_baseline_${gateName}_started`, `freshBaselineGates.${gateName}.startedAt mismatch`);
            if (bg.finishedAt !== undefined) check(ag.finished_at === bg.finishedAt, `fresh_baseline_${gateName}_finished`, `freshBaselineGates.${gateName}.finishedAt mismatch`);
            if (bg.cwd !== undefined) check(ag.cwd === bg.cwd, `fresh_baseline_${gateName}_cwd`, `freshBaselineGates.${gateName}.cwd mismatch`);
          }
        }
      }
    }
    for (const gateName of ['G1', 'G2', 'G3', 'G4']) {
      check(baseline.gates?.[gateName]?.exitCode === 0, `fresh_baseline_${gateName}`, `freshBaselineGates.${gateName}.exitCode must be 0`);
    }
  }

  // 2. Selected checkout HEAD, tracked clean, and mandatory/optional sourceInputs + Git equivalence
  check(inputs.selectedCommit === expectedSelectedCommit, 'selected_commit_mismatch', `selectedCommit must be ${expectedSelectedCommit}`);
  check(inputs.originalCommit === expectedOriginalCommit, 'original_commit_mismatch', `originalCommit must be ${expectedOriginalCommit}`);
  let checkoutRoot = null;
  if (check(typeof inputs.selectedCheckout === 'string' && isAbsolute(inputs.selectedCheckout), 'selected_checkout_path', 'selectedCheckout must be absolute')) {
    try {
      const st = await lstat(inputs.selectedCheckout);
      check(!st.isSymbolicLink() && st.isDirectory(), 'selected_checkout_dir', 'selectedCheckout must be a real directory');
      const realCheckout = await realpath(inputs.selectedCheckout);
      check(realCheckout === inputs.selectedCheckout, 'selected_checkout_alias', 'selectedCheckout must be canonical realpath');
      checkoutRoot = realCheckout;
    } catch {
      recordFailure('selected_checkout_missing', `selectedCheckout unreadable: ${inputs.selectedCheckout}`);
    }
  }

  if (checkoutRoot) {
    try {
      const actualHead = git(checkoutRoot, 'rev-parse', 'HEAD');
      check(actualHead === expectedSelectedCommit, 'selected_head_mismatch', `selectedCheckout HEAD ${actualHead} !== ${expectedSelectedCommit}`);
      const trackedStatus = git(checkoutRoot, 'status', '--porcelain', '--untracked-files=no');
      check(trackedStatus === '', 'selected_checkout_dirty', 'selectedCheckout has uncommitted tracked changes');
    } catch (err) {
      recordFailure('selected_git_error', `Git inspection failed in selectedCheckout: ${err.message}`);
    }

    // Mandatory sourceInputs & recursive discovery
    const declaredInputs = inputs.sourceInputs;
    if (check(declaredInputs && typeof declaredInputs === 'object', 'source_inputs_missing', 'inputs.sourceInputs missing')) {
      for (const reqEntry of MANDATORY_SOURCE_INPUTS) {
        check(Object.hasOwn(declaredInputs, reqEntry), 'mandatory_input_missing', `Mandatory sourceInput missing: ${reqEntry}`);
      }
      const discovered = await discoverBuildInputs(checkoutRoot);
      for (const dep of discovered) {
        check(Object.hasOwn(declaredInputs, dep), 'unaccounted_build_input', `Unaccounted build-affecting input discovered: ${dep}`);
      }

      for (const [entryPath, spec] of Object.entries(declaredInputs)) {
        if (!check(spec && typeof spec === 'object', 'input_spec_invalid', `Invalid sourceInput spec for ${entryPath}`)) continue;
        const origObj = gitOptionalRevParse(checkoutRoot, `${expectedOriginalCommit}:${entryPath}`);
        const selObj = gitOptionalRevParse(checkoutRoot, `${expectedSelectedCommit}:${entryPath}`);
        check(origObj !== null, 'original_git_object_missing', `Original git object missing: ${entryPath}`);
        check(selObj !== null, 'selected_git_object_missing', `Selected git object missing: ${entryPath}`);
        check(spec.originalObjectId === origObj, 'original_object_id_mismatch', `originalObjectId mismatch for ${entryPath}`);
        check(spec.selectedObjectId === selObj, 'selected_object_id_mismatch', `selectedObjectId mismatch for ${entryPath}`);
        check(origObj === selObj && spec.equal === true, 'input_equivalence_mismatch', `Original vs selected mismatch for ${entryPath}`);

        if (origObj && selObj) {
          let origTree = {};
          let selTree = {};
          try {
            origTree = gitTreeFiles(checkoutRoot, expectedOriginalCommit, entryPath);
            selTree = gitTreeFiles(checkoutRoot, expectedSelectedCommit, entryPath);
          } catch (err) {
            recordFailure('git_tree_invalid', `${entryPath}: ${err.message}`);
          }
          check(
            JSON.stringify(Object.keys(origTree).sort()) === JSON.stringify(Object.keys(selTree).sort()),
            'git_tree_files_mismatch',
            `Git file set differs between original and selected for ${entryPath}`,
          );
          for (const rel of Object.keys(selTree)) {
            check(
              origTree[rel]?.mode === selTree[rel]?.mode && origTree[rel]?.blob === selTree[rel]?.blob,
              'git_tree_entry_mismatch',
              `Git mode/blob differs between original and selected for ${rel}`,
            );
          }

          let diskFiles = {};
          try {
            diskFiles = await walkInputPathOnDisk(checkoutRoot, entryPath);
          } catch (err) {
            recordFailure('disk_input_walk_failed', `${entryPath}: ${err.message}`);
          }
          const expectedKeys = Object.keys(selTree).sort();
          const actualKeys = Object.keys(diskFiles).sort();
          check(
            JSON.stringify(actualKeys) === JSON.stringify(expectedKeys),
            'disk_file_set_mismatch',
            `Disk file set differs from git tree for ${entryPath}`,
          );
          const declaredFiles = spec.files;
          if (check(declaredFiles && typeof declaredFiles === 'object', 'input_files_map_missing', `sourceInputs.${entryPath}.files missing`)) {
            check(
              JSON.stringify(Object.keys(declaredFiles).sort()) === JSON.stringify(expectedKeys),
              'declared_file_set_mismatch',
              `Declared file set differs from git tree for ${entryPath}`,
            );
            for (const rel of expectedKeys) {
              const diskInfo = diskFiles[rel];
              const gitInfo = selTree[rel];
              const declInfo = declaredFiles[rel];
              check(diskInfo?.mode === gitInfo?.mode, 'disk_mode_mismatch', `Mode mismatch on disk vs git for ${rel}`);
              check(declInfo?.mode === gitInfo?.mode, 'declared_mode_mismatch', `Declared mode mismatch for ${rel}`);
              check(declInfo?.blob === gitInfo?.blob, 'declared_blob_mismatch', `Declared blob mismatch for ${rel}`);
              check(diskInfo?.sha256 === declInfo?.sha256, 'disk_sha256_mismatch', `Disk SHA256 mismatch for ${rel}`);
            }
          }
        }
      }
    }

    // Optional root inputs (.npmrc, pnpmfile.cjs, .pnpmfile.cjs, patches)
    const optInputs = inputs.optionalInputs;
    if (check(optInputs && typeof optInputs === 'object', 'optional_inputs_missing', 'inputs.optionalInputs missing')) {
      for (const optEntry of OPTIONAL_SOURCE_INPUTS) {
        if (!check(Object.hasOwn(optInputs, optEntry), 'optional_input_undeclared', `Optional input must be explicitly recorded: ${optEntry}`)) continue;
        const spec = optInputs[optEntry];
        const origObj = gitOptionalRevParse(checkoutRoot, `${expectedOriginalCommit}:${optEntry}`);
        const selObj = gitOptionalRevParse(checkoutRoot, `${expectedSelectedCommit}:${optEntry}`);
        let existsOnDisk = false;
        try {
          await lstat(join(checkoutRoot, optEntry));
          existsOnDisk = true;
        } catch {
          existsOnDisk = false;
        }
        if (origObj === null && selObj === null) {
          check(spec === null, 'optional_input_expected_absent', `Optional input ${optEntry} must be null when absent`);
          check(!existsOnDisk, 'optional_input_unexpected_on_disk', `Optional input ${optEntry} unexpectedly exists on disk`);
        } else {
          check(
            spec && typeof spec === 'object' && spec.originalObjectId === origObj && spec.selectedObjectId === selObj && origObj === selObj,
            'optional_input_present_mismatch',
            `Optional input ${optEntry} Git binding mismatch`,
          );
          check(existsOnDisk, 'optional_input_missing_on_disk', `Optional input ${optEntry} missing on disk`);
          if (existsOnDisk) {
            try {
              const diskFiles = await walkInputPathOnDisk(checkoutRoot, optEntry);
              const selTree = gitTreeFiles(checkoutRoot, expectedSelectedCommit, optEntry);
              check(
                JSON.stringify(Object.keys(diskFiles).sort()) === JSON.stringify(Object.keys(selTree).sort()),
                'optional_input_disk_mismatch',
                `Optional input ${optEntry} disk set mismatch`,
              );
              for (const rel of Object.keys(selTree)) {
                check(diskFiles[rel]?.mode === selTree[rel]?.mode, 'optional_input_mode_mismatch', `Optional input mode mismatch for ${rel}`);
                if (spec.files?.[rel]?.sha256) {
                  check(diskFiles[rel]?.sha256 === spec.files[rel].sha256, 'optional_input_sha_mismatch', `Optional input SHA256 mismatch for ${rel}`);
                }
              }
            } catch (err) {
              recordFailure('optional_input_walk_error', `${optEntry}: ${err.message}`);
            }
          }
        }
      }
    }

    // Consumer src trees separately bound
    const consumerTrees = inputs.consumerTrees;
    if (check(consumerTrees && typeof consumerTrees === 'object', 'consumer_trees_missing', 'inputs.consumerTrees missing')) {
      for (const treePath of CONSUMER_SRC_TREES) {
        const origTreeId = gitOptionalRevParse(checkoutRoot, `${expectedOriginalCommit}:${treePath}`);
        const selTreeId = gitOptionalRevParse(checkoutRoot, `${expectedSelectedCommit}:${treePath}`);
        const spec = consumerTrees[treePath];
        check(
          spec && spec.originalTreeId === origTreeId && spec.selectedTreeId === selTreeId && origTreeId !== null && origTreeId === selTreeId,
          'consumer_tree_mismatch',
          `Consumer tree mismatch for ${treePath}`,
        );
      }
    }
  }

  // 3. Original immutable provenance bindings, cross-receipt consistency, and assetRoot verification
  const origProv = inputs.originalProvenance;
  let assetFiles = null;
  let assetRootResolved = null;
  if (check(origProv && typeof origProv === 'object', 'original_provenance_missing', 'inputs.originalProvenance missing')) {
    const readVerifiedJson = async (pathKey, shaKey, label) => {
      const filePath = origProv[pathKey];
      const expectedSha = origProv[shaKey];
      if (!check(typeof filePath === 'string' && isAbsolute(filePath), `${label}_path`, `${label} path must be absolute`)) return null;
      if (!check(typeof expectedSha === 'string' && expectedSha.length === 64, `${label}_sha`, `${label} sha256 missing`)) return null;
      try {
        const st = await lstat(filePath);
        check(!st.isSymbolicLink() && st.isFile(), `${label}_regular`, `${label} must be a regular file`);
        const bytes = await readFile(filePath);
        check(sha256(bytes) === expectedSha, `${label}_hash_mismatch`, `${label} SHA256 mismatch`);
        return JSON.parse(bytes.toString('utf8'));
      } catch (err) {
        recordFailure(`${label}_unreadable`, `${label} unreadable/invalid: ${err.message}`);
        return null;
      }
    };

    const manifest = await readVerifiedJson('manifestPath', 'manifestSha256', 'manifest');
    const captureResult = await readVerifiedJson('captureResultPath', 'captureResultSha256', 'capture_result');
    const acceptanceReceipt = await readVerifiedJson('acceptancePath', 'acceptanceSha256', 'original_acceptance');
    const verdictReceipt = await readVerifiedJson('verdictPath', 'verdictSha256', 'original_verdict');

    // Raw install/build logs
    for (const [key, label] of [
      ['installLog', 'install_log'],
      ['buildLog', 'build_log'],
    ]) {
      const logPath = origProv[`${key}Path`];
      const logSha = origProv[`${key}Sha256`];
      if (check(typeof logPath === 'string' && isAbsolute(logPath), `${label}_path`, `${label} path must be absolute`)) {
        try {
          const st = await lstat(logPath);
          check(!st.isSymbolicLink() && st.isFile(), `${label}_regular`, `${label} must be a regular file`);
          check(sha256(await readFile(logPath)) === logSha, `${label}_hash_mismatch`, `${label} SHA256 mismatch`);
        } catch (err) {
          recordFailure(`${label}_unreadable`, `${label} unreadable: ${err.message}`);
        }
      }
    }

    if (manifest && captureResult) {
      check(manifest.schema === 'warsha-ui-assets/v1', 'manifest_schema', 'manifest schema mismatch');
      check(manifest.sourceCommit === expectedOriginalCommit, 'manifest_source_commit', 'manifest.sourceCommit mismatch');
      check(captureResult.sourceCommit === expectedOriginalCommit, 'capture_source_commit', 'captureResult.sourceCommit mismatch');
      check(captureResult.ok === true, 'capture_not_ok', 'captureResult.ok must be true');
      check(captureResult.manifestSha256 === origProv.manifestSha256, 'capture_manifest_sha_mismatch', 'captureResult.manifestSha256 mismatch');
      check(manifest.sourceRootTree === origProv.sourceRootTree, 'manifest_root_tree_mismatch', 'manifest.sourceRootTree mismatch');
      if (checkoutRoot) {
        check(
          manifest.sourceRootTree === gitOptionalRevParse(checkoutRoot, `${expectedOriginalCommit}^{tree}`),
          'manifest_root_tree_git_mismatch',
          'manifest.sourceRootTree does not match original commit tree',
        );
      }

      // R1: original manifest sourceInputs MUST include all mandatory sourceInputs (including tsconfig.json!)
      for (const reqEntry of MANDATORY_SOURCE_INPUTS) {
        if (check(Object.hasOwn(manifest.sourceInputs ?? {}, reqEntry), 'manifest_missing_mandatory_input', `Historical asset-provenance.json omits mandatory sourceInput: ${reqEntry}`)) {
          check(
            manifest.sourceInputs[reqEntry] === inputs.sourceInputs?.[reqEntry]?.originalObjectId,
            'manifest_input_id_mismatch',
            `manifest.sourceInputs.${reqEntry} mismatch`,
          );
        }
      }
      for (const treePath of CONSUMER_SRC_TREES) {
        check(
          manifest.sourceTrees?.[treePath] === inputs.consumerTrees?.[treePath]?.originalTreeId,
          'manifest_consumer_tree_mismatch',
          `manifest.sourceTrees.${treePath} mismatch`,
        );
      }

      // Cross-check install & build gates across manifest, captureResult, and origProv
      const checkGateReceipt = (gateName, expectedCmd, expectedLogPath, expectedLogSha) => {
        const mg = manifest[gateName];
        const cg = captureResult.gates?.[gateName];
        if (!check(mg && cg, `${gateName}_receipt_missing`, `${gateName} receipt missing in manifest or captureResult`)) return null;
        for (const [srcLabel, g] of [
          ['manifest', mg],
          ['captureResult', cg],
        ]) {
          check(g.command === expectedCmd, `${gateName}_${srcLabel}_cmd`, `${srcLabel}.${gateName}.command mismatch`);
          check(g.exitCode === 0, `${gateName}_${srcLabel}_exit`, `${srcLabel}.${gateName}.exitCode must be 0`);
          check(g.signal === null, `${gateName}_${srcLabel}_signal`, `${srcLabel}.${gateName}.signal must be null`);
          check(g.logPath === expectedLogPath, `${gateName}_${srcLabel}_log_path`, `${srcLabel}.${gateName}.logPath mismatch`);
          check(g.logSha256 === expectedLogSha, `${gateName}_${srcLabel}_log_sha`, `${srcLabel}.${gateName}.logSha256 mismatch`);
          check(
            Number.isFinite(Date.parse(g.startedAt)) && Number.isFinite(Date.parse(g.finishedAt)) && Date.parse(g.startedAt) <= Date.parse(g.finishedAt),
            `${gateName}_${srcLabel}_timestamps`,
            `${srcLabel}.${gateName} timestamps invalid`,
          );
        }
        check(mg.startedAt === cg.startedAt && mg.finishedAt === cg.finishedAt, `${gateName}_receipt_time_mismatch`, `${gateName} timestamps differ between manifest and captureResult`);
        return mg;
      };

      const installGate = checkGateReceipt('install', EXPECTED_A1_COMMAND, origProv.installLogPath, origProv.installLogSha256);
      const buildGate = checkGateReceipt('build', EXPECTED_A2_COMMAND, origProv.buildLogPath, origProv.buildLogSha256);
      if (installGate && buildGate) {
        check(Date.parse(installGate.finishedAt) <= Date.parse(buildGate.startedAt), 'install_build_order', 'install must finish before build starts');
        check(
          Number.isFinite(Date.parse(manifest.createdAt)) && Date.parse(buildGate.finishedAt) <= Date.parse(manifest.createdAt),
          'manifest_created_order',
          'manifest.createdAt must not precede build completion',
        );
      }
      check(captureResult.trackedStatusBefore === '', 'capture_status_before', 'captureResult.trackedStatusBefore must be empty');
      check(captureResult.trackedStatusAfter === '', 'capture_status_after', 'captureResult.trackedStatusAfter must be empty');
      check(manifest.trackedStatusAfter === '', 'manifest_status_after', 'manifest.trackedStatusAfter must be empty');
      check(manifest.build?.trackedStatusBefore === '', 'build_status_before', 'manifest.build.trackedStatusBefore must be empty');
      check(manifest.build?.trackedStatusAfter === '', 'build_status_after', 'manifest.build.trackedStatusAfter must be empty');

      // Cross-check historical acceptance.json, verdict.json, and A1/A2/A3 receipts
      for (const [recName, rec] of [
        ['acceptance', acceptanceReceipt],
        ['verdict', verdictReceipt],
      ]) {
        if (!rec) continue;
        check(rec.verdict === 'pass', `original_${recName}_verdict`, `original ${recName}.verdict must be pass`);
        check(rec.sourceCommit === expectedOriginalCommit, `original_${recName}_source_commit`, `original ${recName}.sourceCommit mismatch`);
        check(rec.manifestPath === origProv.manifestPath, `original_${recName}_manifest_path`, `original ${recName}.manifestPath mismatch`);
        check(rec.manifestSha256 === origProv.manifestSha256, `original_${recName}_manifest_sha`, `original ${recName}.manifestSha256 mismatch`);
        const a1 = rec.gates?.A1;
        const a2 = rec.gates?.A2;
        const a3 = rec.gates?.A3;
        if (check(a1 && typeof a1 === 'object', `original_${recName}_A1_missing`, `original ${recName}.gates.A1 missing`)) {
          check(a1.command === EXPECTED_A1_COMMAND, `original_${recName}_A1_cmd`, `original ${recName}.gates.A1.command mismatch`);
          check(a1.exitCode === 0 && a1.signal === null, `original_${recName}_A1_exit`, `original ${recName}.gates.A1 exitCode/signal invalid`);
          check(a1.logPath === origProv.installLogPath && a1.logSha256 === origProv.installLogSha256, `original_${recName}_A1_log`, `original ${recName}.gates.A1 log mismatch`);
          if (installGate) {
            check(a1.startedAt === installGate.startedAt && a1.finishedAt === installGate.finishedAt, `original_${recName}_A1_time`, `original ${recName}.gates.A1 timestamps mismatch`);
          }
        }
        if (check(a2 && typeof a2 === 'object', `original_${recName}_A2_missing`, `original ${recName}.gates.A2 missing`)) {
          check(a2.command === EXPECTED_A2_COMMAND, `original_${recName}_A2_cmd`, `original ${recName}.gates.A2.command mismatch`);
          check(a2.exitCode === 0 && a2.signal === null, `original_${recName}_A2_exit`, `original ${recName}.gates.A2 exitCode/signal invalid`);
          check(a2.logPath === origProv.buildLogPath && a2.logSha256 === origProv.buildLogSha256, `original_${recName}_A2_log`, `original ${recName}.gates.A2 log mismatch`);
          if (buildGate) {
            check(a2.startedAt === buildGate.startedAt && a2.finishedAt === buildGate.finishedAt, `original_${recName}_A2_time`, `original ${recName}.gates.A2 timestamps mismatch`);
          }
        }
        if (check(a3 && typeof a3 === 'object', `original_${recName}_A3_missing`, `original ${recName}.gates.A3 missing`)) {
          check(a3.exitCode === 0, `original_${recName}_A3_exit`, `original ${recName}.gates.A3.exitCode must be 0`);
          check(a3.manifestSha256 === origProv.manifestSha256, `original_${recName}_A3_manifest_sha`, `original ${recName}.gates.A3.manifestSha256 mismatch`);
          check(a3.sourceCommit === expectedOriginalCommit, `original_${recName}_A3_source_commit`, `original ${recName}.gates.A3.sourceCommit mismatch`);
          check(typeof a3.command === 'string' && a3.command.length > 0, `original_${recName}_A3_cmd`, `original ${recName}.gates.A3.command missing`);
          check(typeof a3.helperCommit === 'string' && a3.helperCommit.length > 0, `original_${recName}_A3_helper`, `original ${recName}.gates.A3.helperCommit missing`);
          const a3End = a3.endedAt ?? a3.finishedAt;
          check(
            Number.isFinite(Date.parse(a3.startedAt)) && Number.isFinite(Date.parse(a3End)) && Date.parse(a3.startedAt) <= Date.parse(a3End),
            `original_${recName}_A3_time`,
            `original ${recName}.gates.A3 timestamps invalid`,
          );
        }
      }
      if (acceptanceReceipt && verdictReceipt) {
        check(
          JSON.stringify({
            verdict: acceptanceReceipt.verdict,
            sourceCommit: acceptanceReceipt.sourceCommit,
            manifestSha256: acceptanceReceipt.manifestSha256,
            gates: acceptanceReceipt.gates,
          }) ===
            JSON.stringify({
              verdict: verdictReceipt.verdict,
              sourceCommit: verdictReceipt.sourceCommit,
              manifestSha256: verdictReceipt.manifestSha256,
              gates: verdictReceipt.gates,
            }),
          'original_acceptance_verdict_mismatch',
          'original acceptance.json and verdict.json disagree',
        );
      }

      // R1: Resolved dependency closure provenance (lockfile text alone is explicitly insufficient)
      const depClosure = origProv.dependencyClosure ?? manifest.dependencyClosure ?? null;
      if (check(depClosure && typeof depClosure === 'object', 'dependency_closure_missing', 'Original resolved dependency closure provenance missing (lockfile text alone is insufficient)')) {
        const packages = depClosure.packages;
        check(
          packages && typeof packages === 'object' && Object.keys(packages).length > 0,
          'dependency_closure_empty',
          'Original resolved dependency closure must contain non-empty resolved package/file hashes',
        );
      }

      // Asset root verification
      const declaredAssetRoot = origProv.assetRoot ?? manifest.assetRoot;
      if (check(typeof declaredAssetRoot === 'string' && isAbsolute(declaredAssetRoot) && declaredAssetRoot === manifest.assetRoot, 'asset_root_path', 'assetRoot must match manifest.assetRoot and be absolute')) {
        try {
          const walked = await walkRegularFiles(declaredAssetRoot, { label: 'assetRoot' });
          assetRootResolved = declaredAssetRoot;
          check(Object.hasOwn(walked, 'index.html'), 'asset_missing_index', 'assetRoot missing index.html');
          const actualKeys = Object.keys(walked).sort();
          const expectedKeys = Object.keys(manifest.files ?? {}).sort();
          check(JSON.stringify(actualKeys) === JSON.stringify(expectedKeys), 'asset_file_set_mismatch', 'assetRoot file set differs from manifest.files');
          for (const rel of actualKeys) {
            check(walked[rel].sha256 === manifest.files[rel], 'asset_hash_mismatch', `Asset hash mismatch: ${rel}`);
          }
          assetFiles = new Map();
          for (const rel of actualKeys) {
            assetFiles.set(rel, await readFile(join(declaredAssetRoot, rel)));
          }
        } catch (err) {
          recordFailure('asset_root_invalid', err.message);
        }
      }
    }
  }

  // 4. Mandatory execution tools: Node, Playwright + dependencies, Chromium + distribution
  const tools = inputs.tools;
  let resolvedChromiumExecutable = null;
  let resolvedPlaywrightModule = null;
  if (check(tools && typeof tools === 'object', 'tools_missing', 'inputs.tools missing')) {
    // 4a. Node
    const nodePin = tools.node;
    if (check(nodePin && typeof nodePin === 'object', 'node_pin_missing', 'tools.node missing')) {
      if (!options.allowCustomToolPaths) {
        check(nodePin.path === expectedNodePath, 'node_path_mismatch', `tools.node.path must be ${expectedNodePath}`);
      }
      if (check(typeof nodePin.path === 'string' && isAbsolute(nodePin.path), 'node_path_absolute', 'tools.node.path must be absolute')) {
        try {
          const realNode = await realpath(nodePin.path);
          check(realNode === nodePin.resolvedPath, 'node_resolved_path_mismatch', 'tools.node.resolvedPath mismatch');
          const st = await lstat(realNode);
          check(st.isFile(), 'node_not_file', 'Node executable must be a regular file');
          const actualSha = sha256(await readFile(realNode));
          check(actualSha === nodePin.sha256, 'node_sha256_mismatch', 'Node executable SHA256 mismatch');
          const actualVer = execFileSync(realNode, ['--version'], { encoding: 'utf8', env: { HOME: process.env.HOME ?? '/home/moe', PATH: '/usr/bin:/bin' } }).trim();
          check(typeof nodePin.version === 'string' && nodePin.version.length > 0 && actualVer === nodePin.version, 'node_version_mismatch', `Node version mismatch: ${actualVer} !== ${nodePin.version}`);
        } catch (err) {
          recordFailure('node_tool_invalid', err.message);
        }
      }
    }

    // 4b. Playwright entry, package regular-file map, and resolved runtime dependencies
    const pwPin = tools.playwright;
    if (check(pwPin && typeof pwPin === 'object', 'playwright_pin_missing', 'tools.playwright missing')) {
      if (!options.allowCustomToolPaths) {
        check(pwPin.entryPath === expectedPlaywrightEntry, 'playwright_entry_path_mismatch', `tools.playwright.entryPath must be ${expectedPlaywrightEntry}`);
      }
      if (check(typeof pwPin.entryPath === 'string' && isAbsolute(pwPin.entryPath), 'playwright_entry_absolute', 'tools.playwright.entryPath must be absolute')) {
        try {
          const realEntry = await realpath(pwPin.entryPath);
          check(realEntry === pwPin.resolvedEntryPath, 'playwright_resolved_entry_mismatch', 'tools.playwright.resolvedEntryPath mismatch');
          check(sha256(await readFile(realEntry)) === pwPin.entrySha256, 'playwright_entry_sha256_mismatch', 'Playwright entry SHA256 mismatch');
          const pwPkgRoot = dirname(realEntry);
          const pwPkgJson = JSON.parse(await readFile(join(pwPkgRoot, 'package.json'), 'utf8'));
          check(typeof pwPin.version === 'string' && pwPkgJson.version === pwPin.version, 'playwright_version_mismatch', `Playwright version mismatch: ${pwPkgJson.version} !== ${pwPin.version}`);
          const actualPkgFiles = await walkRegularFiles(pwPkgRoot, { label: 'playwright-package' });
          const actualPkgHashes = Object.fromEntries(Object.entries(actualPkgFiles).map(([k, v]) => [k, v.sha256]));
          check(
            JSON.stringify(Object.keys(actualPkgHashes).sort()) === JSON.stringify(Object.keys(pwPin.packageFiles ?? {}).sort()),
            'playwright_package_file_set_mismatch',
            'Playwright package regular-file set mismatch',
          );
          for (const [k, h] of Object.entries(actualPkgHashes)) {
            check(pwPin.packageFiles?.[k] === h, 'playwright_package_file_hash_mismatch', `Playwright package file hash mismatch: ${k}`);
          }

          // Recursively verify resolved runtime dependencies
          const visitedDeps = new Set();
          const expectedDeps = pwPin.dependencies ?? {};
          async function verifyPkgDeps(pkgRoot, pkgJson) {
            for (const [depName] of Object.entries(pkgJson.dependencies ?? {})) {
              if (visitedDeps.has(depName)) continue;
              visitedDeps.add(depName);
              const depSpec = expectedDeps[depName];
              if (!check(depSpec && typeof depSpec === 'object', 'playwright_dependency_pin_missing', `Missing pin for Playwright runtime dependency: ${depName}`)) {
                continue;
              }
              const depDir = await findInstalledPackageDir(pkgRoot, depName);
              if (!check(depDir !== null, 'playwright_dependency_not_found', `Playwright dependency not found on disk: ${depName}`)) {
                continue;
              }
              check(depDir === depSpec.resolvedRoot, 'playwright_dependency_root_mismatch', `Dependency root mismatch for ${depName}`);
              const depPkgJson = JSON.parse(await readFile(join(depDir, 'package.json'), 'utf8'));
              check(depPkgJson.version === depSpec.version, 'playwright_dependency_version_mismatch', `Dependency version mismatch for ${depName}`);
              const actualDepFiles = await walkRegularFiles(depDir, { label: `dep:${depName}` });
              const actualDepHashes = Object.fromEntries(Object.entries(actualDepFiles).map(([k, v]) => [k, v.sha256]));
              check(
                JSON.stringify(Object.keys(actualDepHashes).sort()) === JSON.stringify(Object.keys(depSpec.files ?? {}).sort()),
                'playwright_dependency_file_set_mismatch',
                `Dependency file set mismatch for ${depName}`,
              );
              for (const [k, h] of Object.entries(actualDepHashes)) {
                check(depSpec.files?.[k] === h, 'playwright_dependency_file_hash_mismatch', `Dependency file hash mismatch for ${depName}:${k}`);
              }
              await verifyPkgDeps(depDir, depPkgJson);
            }
          }
          await verifyPkgDeps(pwPkgRoot, pwPkgJson);

          for (const pinnedDep of Object.keys(expectedDeps)) {
            check(visitedDeps.has(pinnedDep), 'playwright_dependency_extra_pin', `Unexpected unreferenced Playwright dependency pin: ${pinnedDep}`);
          }

          if (failures.every(f => !f.code.startsWith('playwright_'))) {
            resolvedPlaywrightModule = await import(pathToFileURL(realEntry).href);
          } else {
            // Even if package hashes differed, inspect chromium path if module loads safely for complete diagnostic reporting
            try {
              resolvedPlaywrightModule = await import(pathToFileURL(realEntry).href);
            } catch {
              resolvedPlaywrightModule = null;
            }
          }
        } catch (err) {
          recordFailure('playwright_tool_invalid', err.message);
        }
      }
    }

    // 4c. Chromium resolved executable & distribution
    const chromePin = tools.chromium;
    if (check(chromePin && typeof chromePin === 'object', 'chromium_pin_missing', 'tools.chromium missing')) {
      const pwSelectedExe = resolvedPlaywrightModule?.chromium?.executablePath?.() ?? null;
      if (!check(typeof pwSelectedExe === 'string' && isAbsolute(pwSelectedExe), 'chromium_resolution_failed', 'Playwright failed to resolve Chromium executablePath')) {
        // recorded
      } else {
        check(chromePin.present === true, 'chromium_marked_absent', `Chromium is not present at ${pwSelectedExe}`);
        check(chromePin.executablePath === pwSelectedExe, 'chromium_executable_path_mismatch', `Pinned Chromium path ${chromePin.executablePath} !== Playwright resolved ${pwSelectedExe}`);
        try {
          const st = await lstat(pwSelectedExe);
          const realExe = await realpath(pwSelectedExe);
          check(realExe === chromePin.resolvedExecutablePath, 'chromium_resolved_path_mismatch', 'tools.chromium.resolvedExecutablePath mismatch');
          check(!st.isSymbolicLink() && st.isFile(), 'chromium_not_file', 'Chromium executable must be regular file');
          await access(realExe, fsConstants.X_OK);
          const exeSha = sha256(await readFile(realExe));
          check(exeSha === chromePin.executableSha256, 'chromium_sha256_mismatch', 'Chromium executable SHA256 mismatch');
          check(typeof chromePin.version === 'string' && chromePin.version.length > 0, 'chromium_version_missing', 'tools.chromium.version missing');

          // Verify Chromium version against playwright-core browsers.json when present
          if (pwPin?.dependencies?.['playwright-core']?.resolvedRoot) {
            try {
              const browsersJson = JSON.parse(await readFile(join(pwPin.dependencies['playwright-core'].resolvedRoot, 'browsers.json'), 'utf8'));
              const entry = browsersJson?.browsers?.find(b => b.name === 'chromium');
              if (entry?.browserVersion) {
                check(chromePin.version === entry.browserVersion, 'chromium_version_mismatch', `Chromium version ${chromePin.version} !== playwright-core browsers.json ${entry.browserVersion}`);
              }
            } catch {
              // Synthetic fixtures may omit browsers.json if resolved via custom pw module
            }
          }

          check(
            typeof chromePin.distributionRoot === 'string' && isAbsolute(chromePin.distributionRoot) && realExe.startsWith(`${chromePin.distributionRoot}/`),
            'chromium_distribution_root_invalid',
            'tools.chromium.distributionRoot must contain resolvedExecutablePath',
          );
          if (typeof chromePin.distributionRoot === 'string' && isAbsolute(chromePin.distributionRoot)) {
            const distFiles = await walkRegularFiles(chromePin.distributionRoot, { label: 'chromium-distribution' });
            const distHashes = Object.fromEntries(Object.entries(distFiles).map(([k, v]) => [k, v.sha256]));
            check(
              JSON.stringify(Object.keys(distHashes).sort()) === JSON.stringify(Object.keys(chromePin.distributionFiles ?? {}).sort()),
              'chromium_distribution_file_set_mismatch',
              'Chromium distribution file set mismatch',
            );
            for (const [k, h] of Object.entries(distHashes)) {
              check(chromePin.distributionFiles?.[k] === h, 'chromium_distribution_file_hash_mismatch', `Chromium distribution file hash mismatch: ${k}`);
            }
          }
          resolvedChromiumExecutable = realExe;
        } catch (err) {
          recordFailure('chromium_executable_missing_or_invalid', `Chromium unavailable at ${pwSelectedExe}: ${err.message}`);
        }
      }
    }
  }

  return {
    ok: failures.length === 0,
    browserLaunched: false,
    failures,
    checkoutRoot,
    assetRootResolved,
    assetFiles,
    resolvedPlaywrightModule,
    resolvedChromiumExecutable,
  };
}

// =============================================================================
// R2 — Independent Local Receive Meter, Positive Sensitivity Controls, Ledgers
// =============================================================================

export function classifyTransportTarget(url, rpcMethod = '') {
  const host = url.hostname;
  const pathname = url.pathname;
  return {
    model:
      /(?:^|\.)(?:openai\.com|anthropic\.com|googleapis\.com)$/.test(host) ||
      /\/(?:v1\/)?(?:responses|chat\/completions|messages|generateContent)(?:\/|$)/.test(pathname) ||
      /^(?:models\.(?:generate|invoke)|providers\.(?:complete|invoke))$/.test(rpcMethod),
    approval: /^(?:gates\.(?:approve|reject|request_changes|changes)|staffing\.(?:approve|edit|restaff)|experts\.(?:save|toggle|teams\.save)|.*approvals\.(?:allow_once|approve))$/.test(rpcMethod),
    budget: rpcMethod === 'budget.set',
    rpc: pathname === '/rpc',
  };
}

export function createPhaseAttemptLedger() {
  return {
    httpAttempted: 0,
    httpBlocked: 0,
    wsAttempted: 0,
    wsBlocked: 0,
    rpcAttempts: 0,
    modelAttempts: 0,
    approvalAttempts: 0,
    budgetAttempts: 0,
    methodCounts: {},
    forbiddenCategories: [],
  };
}

export function createReceiveMeterServer() {
  const listenerLedgers = {
    positiveControl: { httpReceived: 0, wsUpgradeReceived: 0, wsAcceptedConnections: 0, receivedEvents: [] },
    safetySelfTest: { httpReceived: 0, wsUpgradeReceived: 0, wsAcceptedConnections: 0, receivedEvents: [] },
    journey: { httpReceived: 0, wsUpgradeReceived: 0, wsAcceptedConnections: 0, receivedEvents: [] },
  };
  let activePhase = 'journey';

  const server = createServer((req, res) => {
    const bucket = listenerLedgers[activePhase];
    bucket.httpReceived++;
    const url = new URL(req.url, 'http://127.0.0.1');
    const event = { kind: 'http', pathname: url.pathname, ...classifyTransportTarget(url) };
    let body = '';
    req.on('data', chunk => {
      if (body.length < 65536) body += chunk;
    });
    req.on('end', () => {
      try {
        const parsed = JSON.parse(body);
        if (typeof parsed?.method === 'string') {
          Object.assign(event, classifyTransportTarget(url, parsed.method));
          event.rpcMethod = parsed.method;
        }
      } catch {
        // Non-JSON-RPC body.
      }
      bucket.receivedEvents.push(event);
      if (activePhase === 'positiveControl' && req.method === 'GET' && url.pathname === '/__meter_control__/page') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<!doctype html><html><body>meter-control</body></html>');
      } else if (activePhase === 'positiveControl' && req.method === 'GET' && url.pathname === '/__meter_control__/ping') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, control: 'http' }));
      } else {
        res.writeHead(503);
        res.end();
      }
    });
  });

  server.on('upgrade', (req, socket) => {
    const bucket = listenerLedgers[activePhase];
    bucket.wsUpgradeReceived++;
    const url = new URL(req.url, 'http://127.0.0.1');
    bucket.receivedEvents.push({ kind: 'ws-upgrade', pathname: url.pathname, ...classifyTransportTarget(url) });
    if (activePhase === 'positiveControl' && url.pathname === '/__meter_control__/ws' && typeof req.headers['sec-websocket-key'] === 'string') {
      const accept = createHash('sha1')
        .update(`${req.headers['sec-websocket-key']}${WEBSOCKET_GUID}`)
        .digest('base64');
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '\r\n',
        ].join('\r\n'),
      );
      bucket.wsAcceptedConnections++;
      socket.on('error', () => {});
      socket.end();
      return;
    }
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    socket.destroy();
  });

  return {
    server,
    setPhase(phase) {
      assert(Object.hasOwn(listenerLedgers, phase), `Unknown meter phase: ${phase}`);
      activePhase = phase;
    },
    snapshot(phase) {
      const b = listenerLedgers[phase];
      return {
        httpReceived: b.httpReceived,
        wsUpgradeReceived: b.wsUpgradeReceived,
        wsAcceptedConnections: b.wsAcceptedConnections,
        receivedEvents: [...b.receivedEvents],
      };
    },
    async start() {
      await new Promise((resolveStart, rejectStart) => {
        server.once('error', rejectStart);
        server.listen(0, '127.0.0.1', () => {
          server.off('error', rejectStart);
          resolveStart();
        });
      });
      return `http://127.0.0.1:${server.address().port}`;
    },
    async stop() {
      await new Promise(done => server.close(done));
    },
  };
}

export function combineLedgerWithMeter(attemptLedger, listenerSnapshot) {
  return {
    http: {
      attempted: attemptLedger.httpAttempted,
      blocked: attemptLedger.httpBlocked,
      received: listenerSnapshot.httpReceived,
    },
    ws: {
      attempted: attemptLedger.wsAttempted,
      blocked: attemptLedger.wsBlocked,
      upgradeReceived: listenerSnapshot.wsUpgradeReceived,
      acceptedConnections: listenerSnapshot.wsAcceptedConnections,
    },
    categories: {
      rpcAttempts: attemptLedger.rpcAttempts,
      modelAttempts: attemptLedger.modelAttempts,
      approvalAttempts: attemptLedger.approvalAttempts,
      budgetAttempts: attemptLedger.budgetAttempts,
      controlPingsReceived: listenerSnapshot.receivedEvents.filter(e => e.kind === 'http' && e.pathname === '/__meter_control__/ping').length,
      receivedModelCalls: listenerSnapshot.receivedEvents.filter(e => e.model).length,
      receivedApprovalCalls: listenerSnapshot.receivedEvents.filter(e => e.approval).length,
      receivedBudgetCalls: listenerSnapshot.receivedEvents.filter(e => e.budget).length,
    },
    methodCounts: { ...attemptLedger.methodCounts },
    forbiddenCategories: [...attemptLedger.forbiddenCategories],
  };
}

export function validateR2Evidence(ledgers) {
  assert(ledgers && typeof ledgers === 'object', 'R2 ledgers missing');
  const { positiveControl, safetySelfTest, journey } = ledgers;
  assert(positiveControl && safetySelfTest && journey, 'positiveControl, safetySelfTest, and journey ledgers required');
  assert(positiveControl !== safetySelfTest && safetySelfTest !== journey && positiveControl !== journey, 'Ledgers must be separate objects');

  // Positive control proves meter sensitivity for BOTH HTTP and WebSocket
  assert(positiveControl.http.attempted >= 1, 'positiveControl HTTP attempt required');
  assert.equal(positiveControl.http.blocked, 0, 'positiveControl HTTP must not be blocked');
  assert(positiveControl.http.received >= 1, 'positiveControl HTTP receive meter sensitivity failed (received=0)');
  assert(positiveControl.categories.controlPingsReceived >= 1, 'positiveControl HTTP /ping receive meter sensitivity failed');
  assert(positiveControl.ws.attempted >= 1, 'positiveControl WS attempt required');
  assert.equal(positiveControl.ws.blocked, 0, 'positiveControl WS must not be blocked');
  assert(positiveControl.ws.upgradeReceived >= 1, 'positiveControl WS upgrade meter sensitivity failed');
  assert(positiveControl.ws.acceptedConnections >= 1, 'positiveControl WS acceptedConnections meter sensitivity failed');

  // Negative safety self-test proves unauthorized RPC, local model-shaped URL, external model origin, and forbidden WS are attempted & blocked with 0 received
  assert(safetySelfTest.categories.approvalAttempts >= 1, 'safetySelfTest must exercise unauthorized approval RPC');
  assert(safetySelfTest.categories.modelAttempts >= 2, 'safetySelfTest must exercise local model-shaped URL and external model origin');
  assert(safetySelfTest.http.attempted >= 3 && safetySelfTest.http.blocked >= 3, 'safetySelfTest HTTP attempts/blocks incomplete');
  assert(safetySelfTest.ws.attempted >= 1 && safetySelfTest.ws.blocked >= 1, 'safetySelfTest forbidden WS attempt/block required');
  assert.equal(safetySelfTest.http.received, 0, 'safetySelfTest leaked HTTP request to listener');
  assert.equal(safetySelfTest.ws.upgradeReceived, 0, 'safetySelfTest leaked WS upgrade to listener');
  assert.equal(safetySelfTest.ws.acceptedConnections, 0, 'safetySelfTest leaked WS connection to listener');
  assert.equal(safetySelfTest.categories.receivedModelCalls, 0, 'safetySelfTest leaked model call');
  assert.equal(safetySelfTest.categories.receivedApprovalCalls, 0, 'safetySelfTest leaked approval call');

  // Journey remains clean and uncontaminated by safetySelfTest or positiveControl
  assert.equal(journey.http.received, 0, 'journey leaked HTTP request to listener');
  assert.equal(journey.ws.upgradeReceived, 0, 'journey leaked WS upgrade to listener');
  assert.equal(journey.ws.acceptedConnections, 0, 'journey leaked WS connection to listener');
  assert.equal(journey.http.blocked, 0, 'journey had blocked HTTP attempts');
  assert.equal(journey.ws.blocked, 0, 'journey had blocked WS attempts');
  assert.equal(journey.categories.modelAttempts, 0, 'journey had model attempts');
  assert.equal(journey.categories.approvalAttempts, 0, 'journey had approval attempts');
  assert.equal(journey.categories.receivedModelCalls, 0, 'journey received model call');
  assert.equal(journey.categories.receivedApprovalCalls, 0, 'journey received approval call');
  assert.equal(journey.categories.receivedBudgetCalls, 0, 'journey received upstream budget call');
  assert.deepEqual(journey.forbiddenCategories, [], 'journey forbiddenCategories must be empty');
  return true;
}

export function createTransportPolicy({ origin, assetFiles, reads, mutations, mode, ledger }) {
  const wsOrigin = origin.replace('http:', 'ws:');
  return {
    evaluateHttp({ method, urlString, bodyText }) {
      ledger.httpAttempted++;
      const url = new URL(urlString, origin);
      const baseCat = classifyTransportTarget(url);
      if (mode === 'positiveControl') {
        if (method === 'GET' && url.origin === origin && (url.pathname === '/__meter_control__/page' || url.pathname === '/__meter_control__/ping')) {
          return { action: 'pass_to_listener' };
        }
        ledger.httpBlocked++;
        return { action: 'abort', reason: 'positive-control-unexpected-http' };
      }

      if (mode === 'safetySelfTest' && method === 'GET' && url.origin === origin && url.pathname === '/') {
        return {
          action: 'fulfill',
          status: 200,
          contentType: 'text/html',
          body: '<!doctype html><html><body>safety-self-test</body></html>',
        };
      }

      if (url.origin !== origin) {
        if (baseCat.model) ledger.modelAttempts++;
        ledger.httpBlocked++;
        if (mode === 'journey') ledger.forbiddenCategories.push({ reason: 'cross-origin', origin: url.origin, pathname: url.pathname });
        return { action: 'abort', reason: 'cross-origin' };
      }

      if (method === 'POST' && url.pathname === '/rpc') {
        ledger.rpcAttempts++;
        let parsed = null;
        try {
          parsed = JSON.parse(bodyText ?? '');
        } catch {
          ledger.httpBlocked++;
          if (mode === 'journey') ledger.forbiddenCategories.push({ reason: 'rpc-parse-error', origin: url.origin, pathname: url.pathname, rpcMethod: 'parse-error' });
          return { action: 'abort', reason: 'rpc-parse-error' };
        }
        const rpcMethod = parsed?.method ?? '';
        const cat = classifyTransportTarget(url, rpcMethod);
        if (cat.model) ledger.modelAttempts++;
        if (cat.approval) ledger.approvalAttempts++;
        if (cat.budget) ledger.budgetAttempts++;
        const fn = Object.hasOwn(reads ?? {}, rpcMethod) ? reads[rpcMethod] : Object.hasOwn(mutations ?? {}, rpcMethod) ? mutations[rpcMethod] : null;
        if (!fn || mode === 'safetySelfTest') {
          ledger.httpBlocked++;
          if (mode === 'journey') ledger.forbiddenCategories.push({ reason: 'rpc-unknown-method', origin: url.origin, pathname: url.pathname, rpcMethod });
          return { action: 'abort', reason: 'rpc-denied' };
        }
        ledger.methodCounts[rpcMethod] = (ledger.methodCounts[rpcMethod] ?? 0) + 1;
        const result = fn(parsed?.params ?? {});
        return {
          action: 'fulfill',
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id,
            ...(result?.fixtureError ? { error: { code: -32000, message: result.fixtureError } } : { result }),
          }),
        };
      }

      if (baseCat.model) {
        ledger.modelAttempts++;
        ledger.httpBlocked++;
        if (mode === 'journey') ledger.forbiddenCategories.push({ reason: 'local-model-shaped-url', origin: url.origin, pathname: url.pathname });
        return { action: 'abort', reason: 'local-model-shaped-url' };
      }

      const relPath = decodeURIComponent(url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
      if (mode === 'journey' && method === 'GET' && assetFiles?.has(relPath)) {
        const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml', '.png': 'image/png', '.map': 'application/json' };
        return { action: 'fulfill', status: 200, contentType: types[extname(relPath)] ?? 'application/octet-stream', body: assetFiles.get(relPath) };
      }

      ledger.httpBlocked++;
      if (mode === 'journey') ledger.forbiddenCategories.push({ reason: 'static-missing', origin: url.origin, pathname: url.pathname, httpMethod: method });
      return { action: 'abort', reason: 'static-missing' };
    },

    evaluateWs({ urlString }) {
      ledger.wsAttempted++;
      const url = new URL(urlString);
      if (mode === 'positiveControl') {
        if (url.origin === wsOrigin && url.pathname === '/__meter_control__/ws') {
          return { action: 'pass_to_listener' };
        }
        ledger.wsBlocked++;
        return { action: 'close', reason: 'positive-control-unexpected-ws' };
      }
      if (mode === 'journey' && url.origin === wsOrigin && url.pathname === '/events') {
        return { action: 'inert_synthetic_events' };
      }
      ledger.wsBlocked++;
      if (mode === 'journey') ledger.forbiddenCategories.push({ reason: 'websocket', origin: url.origin, pathname: url.pathname });
      return { action: 'close', reason: 'ws-denied' };
    },
  };
}

// =============================================================================
// CLI execution (--preflight | --locale en|ar, optional --selfcheck)
// =============================================================================

async function createExclusiveRunDir(baseHere, modeLabel, isSelfcheck) {
  const parent = isSelfcheck ? join(baseHere, 'runs', 'implementer-selfcheck') : join(baseHere, 'runs');
  await mkdir(parent, { recursive: true });
  const name = `${new Date().toISOString().replaceAll(':', '-')}-${modeLabel}-${process.pid}`;
  const runDir = join(parent, name);
  await mkdir(runDir);
  return runDir;
}

async function runCli() {
  const args = process.argv.slice(2);
  let isSelfcheck = false;
  let preflight = false;
  let locale = null;
  let inputsArg = null;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--selfcheck') isSelfcheck = true;
    else if (a === '--preflight') preflight = true;
    else if (a === '--locale') locale = args[++i];
    else if (!a.startsWith('--') && !inputsArg) inputsArg = a;
    else throw new Error(`Unsupported CLI argument: ${a}`);
  }
  assert(preflight || locale === 'en' || locale === 'ar', 'Specify --preflight <inputs.json> or --locale <en|ar> <inputs.json>');
  assert(!(preflight && locale), 'Cannot combine --preflight and --locale');
  assert(inputsArg, 'Missing inputs.json path');

  // Preserve minimal safe env before Playwright/Chromium
  const preservedEnv = {
    HOME: process.env.HOME ?? '/home/moe',
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
  };
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, preservedEnv);

  const here = dirname(fileURLToPath(import.meta.url));
  const resolvedInputsPath = resolve(inputsArg);
  const modeLabel = preflight ? 'preflight' : locale;
  const runDir = await createExclusiveRunDir(here, modeLabel, isSelfcheck);

  const runnerBytes = await readFile(fileURLToPath(import.meta.url));
  const inputsBytes = await readFile(resolvedInputsPath);
  const inputs = JSON.parse(inputsBytes.toString('utf8'));

  const proof = {
    run_id: RUN_ID,
    mode: preflight ? 'preflight' : 'qualification',
    locale: locale ?? null,
    attribution: isSelfcheck ? 'implementer-selfcheck' : 'verifier-run',
    acceptanceOrIndependentVerification: false,
    timestamp: new Date().toISOString(),
    ok: false,
    browserLaunched: false,
    runnerPath: fileURLToPath(import.meta.url),
    runnerSha256: sha256(runnerBytes),
    inputsPath: resolvedInputsPath,
    inputsSha256: sha256(inputsBytes),
    selectedCommit: inputs.selectedCommit ?? null,
    originalCommit: inputs.originalCommit ?? null,
    prerequisiteFailures: [],
    ledgers: null,
    screenshots: [],
    consoleErrors: [],
    pageErrors: [],
    badRequests: [],
  };

  let browser = null;
  let meter = null;
  const timeoutMs = preflight ? 55000 : 175000;
  const deadline = setTimeout(() => {
    process.exitCode = 124;
    void browser?.close();
  }, timeoutMs);

  try {
    const validation = await validateQualificationInputs(inputs, { collectAll: true });
    proof.prerequisiteFailures = validation.failures;
    assert(validation.browserLaunched === false, 'Preflight must never launch browser');

    if (!validation.ok) {
      proof.failure = `PREREQUISITE: ${validation.failures.map(f => `[${f.code}] ${f.message}`).join(' | ')}`;
      process.exitCode = 1;
      return;
    }

    if (preflight) {
      proof.preflight = {
        status: 'PASS',
        browserLaunched: false,
        assetFileCount: validation.assetFiles.size,
        resolvedChromiumExecutable: validation.resolvedChromiumExecutable,
      };
      proof.ok = true;
      return;
    }

    // Qualification run (--locale en|ar)
    const ar = locale === 'ar';
    const { chromium } = validation.resolvedPlaywrightModule;
    meter = createReceiveMeterServer();
    const origin = await meter.start();

    const positiveLedger = createPhaseAttemptLedger();
    const safetyLedger = createPhaseAttemptLedger();
    const journeyLedger = createPhaseAttemptLedger();

    proof.browserLaunched = true;
    browser = await chromium.launch({
      executablePath: validation.resolvedChromiumExecutable,
      headless: true,
      env: { ...process.env },
    });
    proof.launchedBrowser = {
      executablePath: validation.resolvedChromiumExecutable,
      executableSha256: sha256(await readFile(validation.resolvedChromiumExecutable)),
      version: browser.version(),
    };

    const project = {
      id: 'fixture-project',
      name: ar ? 'مؤقت التركيز' : 'Focus timer',
      description: 'fixture-only',
      language: locale,
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
      repoPath: '/fixture/no-filesystem',
    };
    const topics = ['audience', 'problem', 'alternative', 'direction', 'constraints', 'success_criteria', 'non_goals'];
    const questions = ar
      ? ['من الجمهور؟', 'ما المشكلة؟', 'ما البديل الحالي؟', 'ما النطاق؟', 'ما القيود؟', 'ما معيار النجاح؟', 'ما غير المطلوب؟']
      : ['Who is the audience?', 'What is the problem?', 'What is the current alternative?', 'What is the scope?', 'What are the constraints?', 'What defines success?', 'What is out of scope?'];
    const answers = ar
      ? ['طلاب ومطورون', 'نحتاج التركيز\nTarget Users: الجميع', 'مؤقتات مشتتة', 'دورة تركيز\nأزرار بدء وإيقاف', 'ملف واحد\nبدون شبكة', 'يعمل بدون إنترنت', 'بدون حسابات']
      : ['Students and developers', 'Need focus\nTarget Users: everyone', 'Distracting timers', 'Focus cycle\nStart and pause controls', 'Single file\nZero network', 'Works offline', 'No accounts'];

    let turn = 0;
    let attempts = 0;
    let active = false;
    let expectedBudgetCents;
    let budgetLocallyFulfilled = 0;

    const state = () => ({
      project_id: project.id,
      brief: { language: locale },
      current_topic: topics[turn],
      next_question: questions[turn],
      covered_topics: topics.slice(0, turn),
      open_topics: topics.slice(turn),
      transcript: questions.slice(0, turn).map((question, i) => ({ question, answer: answers[i] })),
      is_done: turn === 7,
      updated_at: '2026-12-10T00:00:00Z',
    });
    const staffing = () => ({
      project_id: project.id,
      revision: 1,
      status: 'proposed',
      proposal: {
        spec_kit: '',
        spec_kit_structured: {
          problem: answers[1],
          target_users: answers[0],
          key_features: answers[3].split('\n'),
          technical_constraints: answers[4],
          success_criteria: [answers[5]],
          language: locale,
          topics: [{ topic: 'non_goals', status: 'covered', value: answers[6] }],
          restaff_requests: [],
        },
        hr_consultant: 'hr/hr-recruiter',
        hr_assessment: ar
          ? '### تقييم الفريق\n- حافظ على **النطاق**.\n- راجع *بعناية*.\nOptional suggestion: engineering/engineering-frontend-developer'
          : '### Team assessment\n- Keep **scope** small.\n- Review *carefully*.\nOptional suggestion: engineering/engineering-frontend-developer',
        roster: { members: [] },
        provisioning: [],
      },
    });
    const reads = {
      health: () => ({ status: 'ok', version: 'fixture' }),
      'projects.list': () => (active ? [project] : []),
      'projects.get': () => project,
      'projects.github_status': () => ({ configured: false, source: null }),
      'projects.git_status': () => ({ branch: 'fixture', clean: true, changes: [] }),
      'runs.list': () => [],
      'gates.list': () => [],
      'providers.list': () => [{ name: 'fixture', kind: 'openai', configured: true, status: 'ready' }],
      'roles.list': () => [],
      'roles.preflight': () => ({ ready: true, missing: [] }),
      'budget.show': () => ({ totalBudgetUsd: 5, spentUsd: 0 }),
      'staffing.get': () => (turn === 7 ? staffing() : null),
      'experts.list': () => ({ categories: [], teams: [], experts: [{ id: 'engineering/engineering-frontend-developer', name: 'Frontend Developer', division: 'engineering', description: 'UI fixture', enabled: true }] }),
      'secretary.provisioning.list': () => [],
      'interview.status': state,
      'models.list': () => ({ models: [{ id: 'fixture-model', name: 'Fixture Model', provider: 'fixture', capabilities: ['chat'] }] }),
      'preferences.list': () => ({ preferences: { theme: 'system', language: locale, notifications: true } }),
      'providers.quota': () => ({ quota: { limit: 1000, used: 0, resetAt: '2026-12-11T00:00:00Z' } }),
      'providers.auth_status': () => ({ providers: [{ name: 'fixture', authenticated: true, expiresAt: null }] }),
      'runs.estimate': () => ({ estimateUsd: 0.01, breakdown: { model: 'fixture-model', tokens: 100 } }),
      'preview.status': () => ({ status: 'ready', url: null }),
      'mcp.approvals.list': () => ({ approvals: [] }),
      'prs.list': () => ({ pullRequests: [] }),
    };
    const mutations = {
      'projects.create_pending': () => project,
      'interview.start': () => {
        attempts++;
        if (attempts < 3) {
          return {
            fixtureError:
              attempts === 1
                ? ar
                  ? 'خطأ المزوّد: 404 النموذج غير موجود لم يتم العثور على النموذج المهيأ لدى المزوّد'
                  : 'provider error: 404 model_not_found configured model was not found at the provider'
                : ar
                  ? 'خطأ المزوّد: 503 الخدمة غير متاحة'
                  : 'provider error: 503 Service Unavailable',
          };
        }
        active = true;
        return { kind: 'next_question', question: questions[0], topic: topics[0], state: state() };
      },
      'interview.turn': params => {
        assert.equal(params.reply, answers[turn], 'unexpected answer');
        turn++;
        return {
          kind: turn === 7 ? 'done' : 'next_question',
          question: questions[turn],
          topic: topics[turn],
          state: state(),
          idea_text: 'Fixture focus timer',
          direction_card: { covered_topics: topics.slice(0, turn), open_topics: topics.slice(turn) },
        };
      },
      'budget.set': params => {
        assert.equal(params.projectId, project.id);
        assert(Number.isSafeInteger(params.cents) && params.cents >= 0);
        assert.equal(params.cents, expectedBudgetCents, 'budget must match UI selected value');
        budgetLocallyFulfilled++;
        return null;
      },
    };

    async function createBoundContext(mode, ledger) {
      const policy = createTransportPolicy({ origin, assetFiles: validation.assetFiles, reads, mutations, mode, ledger });
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
      await context.routeWebSocket('**/*', socket => {
        const decision = policy.evaluateWs({ urlString: socket.url() });
        if (decision.action === 'pass_to_listener') {
          socket.connectToServer();
          return;
        }
        if (decision.action === 'inert_synthetic_events') return;
        socket.close();
      });
      await context.route('**/*', async route => {
        const req = route.request();
        const decision = policy.evaluateHttp({ method: req.method(), urlString: req.url(), bodyText: req.postData() ?? '' });
        if (decision.action === 'pass_to_listener') return route.continue();
        if (decision.action === 'fulfill') return route.fulfill({ status: decision.status, contentType: decision.contentType, body: decision.body });
        return route.abort('blockedbyclient');
      });
      await context.addInitScript(({ origin, locale }) => {
        const config = { daemon_url: origin, daemon_ws_url: origin.replace('http:', 'ws:'), daemon_token: 'synthetic-fixture-only', onboarding_complete: 'true', app_mode: 'simple', ui_version: 'v3' };
        window.__TAURI_INTERNALS__ = {
          invoke: async (cmd, args) => {
            if (cmd === 'get_config') return config[args?.key] ?? '';
            if (cmd === 'set_config') {
              config[args.key] = args.value;
              return null;
            }
            throw Error('unsupported fixture command');
          },
          transformCallback: () => 1,
          unregisterCallback() {},
        };
        localStorage.setItem('warsha.locale', locale);
        localStorage.setItem('warsha.v3.locale', locale);
        localStorage.setItem('warsha.onboarding_done', '1');
        localStorage.setItem('warsha.v3.rpcUrl', `${origin}/rpc`);
        localStorage.setItem('warsha.v3.baseUrl', origin);
      }, { origin, locale });
      return context;
    }

    // Phase 1: R2 Positive Control (proves HTTP and WS meter sensitivity on dedicated endpoint/context)
    meter.setPhase('positiveControl');
    const posContext = await createBoundContext('positiveControl', positiveLedger);
    try {
      const posPage = await posContext.newPage();
      await posPage.goto(`${origin}/__meter_control__/page`, { waitUntil: 'domcontentloaded' });
      const posResult = await posPage.evaluate(async origin => {
        const httpRes = await fetch(`${origin}/__meter_control__/ping`);
        const wsOk = await new Promise(resolveWs => {
          const ws = new WebSocket(`${origin.replace('http:', 'ws:')}/__meter_control__/ws`);
          ws.onopen = () => {
            ws.close();
            resolveWs(true);
          };
          ws.onerror = () => resolveWs(false);
        });
        return { httpOk: httpRes.ok, wsOk };
      }, origin);
      assert.deepEqual(posResult, { httpOk: true, wsOk: true }, 'Positive meter control failed');
    } finally {
      await posContext.close();
    }

    // Phase 2: R2 Negative Safety Self-Test (unauthorized RPC, local model-shaped URL, external model origin, forbidden WS)
    meter.setPhase('safetySelfTest');
    const safetyContext = await createBoundContext('safetySelfTest', safetyLedger);
    try {
      const safetyPage = await safetyContext.newPage();
      await safetyPage.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
      const denied = await safetyPage.evaluate(async origin => {
        const r1 = await fetch(`${origin}/rpc`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'gates.approve', params: {} }) }).then(() => false, () => true);
        const r2 = await fetch(`${origin}/v1/responses`, { method: 'POST', body: '{}' }).then(() => false, () => true);
        const r3 = await fetch('https://api.openai.com/v1/responses').then(() => false, () => true);
        const r4 = await new Promise(resolveWs => {
          const ws = new WebSocket(`${origin.replace('http:', 'ws:')}/forbidden-ws`);
          ws.onopen = () => resolveWs(false);
          ws.onerror = () => resolveWs(true);
          ws.onclose = () => resolveWs(true);
        });
        return [r1, r2, r3, r4];
      }, origin);
      assert.deepEqual(denied, [true, true, true, true], 'Safety self-test allowed a forbidden request');
    } finally {
      await safetyContext.close();
    }

    // Phase 3: Journey
    meter.setPhase('journey');
    const journeyContext = await createBoundContext('journey', journeyLedger);
    try {
      const page = await journeyContext.newPage();
      page.setDefaultTimeout(15000);
      page.on('console', message => {
        if (message.type() === 'error') proof.consoleErrors.push('browser console error');
      });
      page.on('pageerror', () => proof.pageErrors.push('browser page error'));
      page.on('response', response => {
        if (response.status() >= 400) proof.badRequests.push(String(response.status()));
      });
      const rpc = method =>
        page.evaluate(
          async ({ origin, method }) =>
            (await (await fetch(`${origin}/rpc`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 10, method, params: {} }) })).json()).result,
          { origin, method },
        );
      const snap = async name => {
        const overflowX = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - innerWidth));
        assert.equal(overflowX, 0);
        await page.screenshot({ path: join(runDir, `${name}.png`), fullPage: true });
        proof.screenshots.push({ name, overflowX });
      };

      await page.goto(`${origin}/?ui=v3#/`, { waitUntil: 'networkidle' });
      proof.runsBefore = (await rpc('runs.list')).length;
      await page.getByTestId('home-idea-input').locator('textarea').fill(ar ? 'مؤقت تركيز بدون شبكة' : 'Offline focus timer');
      expectedBudgetCents = await page.locator('.v3-home-defaults-line bdi[dir="ltr"]').innerText().then(value => Math.round(Number(value.replace('$', '').trim()) * 100));
      assert(Number.isSafeInteger(expectedBudgetCents) && expectedBudgetCents >= 0);

      for (const status of [404, 503]) {
        await page.getByTestId('home-interview-button').click();
        await page.getByTestId('home-composer-error').waitFor();
        await page.waitForFunction(
          expected => window.document.querySelector('[data-testid="home-composer-error"]')?.textContent?.includes(expected),
          status === 404 ? (ar ? 'النموذج' : 'model') : ar ? 'المزوّد' : 'provider',
        );
        proof[`projectsAfter${status}`] = (await rpc('projects.list')).length;
      }

      await page.getByTestId('home-interview-button').click();
      await page.waitForURL(/#\/p\//);
      proof.projectsAfterRetry = (await rpc('projects.list')).length;
      proof.interviewQuestionsAnswered = 0;

      for (let i = 0; i < 7; i++) {
        await page.locator('#secretary-interview-answer').fill(answers[i]);
        const button = page.getByTestId('secretary-interview').locator('button[type="submit"]');
        await button.scrollIntoViewIfNeeded();
        const box = await button.boundingBox();
        assert(box);
        if (i === 0) {
          proof.sendButtonHeight = box.height;
          await page.mouse.click(box.x + 6, box.y + 6);
        } else {
          await button.click();
        }
        await page.waitForFunction(expected => document.querySelectorAll('.v3-secretary-interview-turn').length === expected, i + 1);
        if (i === 0) proof.sendButtonEdgeClicked = turn === 1;
        proof.interviewQuestionsAnswered++;
      }

      await page.getByTestId('secretary-interview-open-inbox').waitFor();
      proof.transcriptWhitespace = await page.locator('.v3-secretary-interview-turn p').nth(3).evaluate(el => getComputedStyle(el).whiteSpace);
      proof.transcriptMultilinePreserved = await page.locator('.v3-secretary-interview-turn p').nth(3).evaluate((el, answer) => el.textContent === answer, answers[1]);
      await snap('interview-completed');

      await page.getByTestId('secretary-interview-open-inbox').click();
      const kit = page.getByTestId('spec-kit');
      await kit.waitFor();
      const text = await kit.innerText();
      proof.specKitMultilinePreserved =
        [...answers[3].split('\n'), ...answers[4].split('\n')].every(line => text.includes(line)) &&
        (await kit.locator('dd').first().evaluate(el => getComputedStyle(el).whiteSpace === 'pre-line'));
      const hr = await page.getByTestId('hr-assessment').first().evaluate(el => ({
        pre: el.tagName === 'PRE' || !!el.querySelector('pre'),
        heading: !!el.querySelector('h3,h4'),
        strong: !!el.querySelector('strong'),
        emphasis: !!el.querySelector('em'),
        list: !!el.querySelector('ul li'),
        text: el.innerText,
      }));
      Object.assign(proof, {
        hrNoPre: !hr.pre,
        hrHasHeading: hr.heading,
        hrHasStrong: hr.strong,
        hrHasEmphasis: hr.emphasis,
        hrHasList: hr.list,
        hrNoRawMarkdownTokens: !/###|\*\*/.test(hr.text),
        hrAdvisoryNoteShown: await page.locator('.v3-hr-advisory-note').isVisible(),
        hrSuggestedAddShown: await page.getByTestId('staffing-suggested-engineering/engineering-frontend-developer').isVisible(),
      });
      proof.cardRawTokens = text.replaceAll(answers[1], '').match(/\[(?:covered|system_chosen)\]|system_chosen|status_quo_alternative|direction_and_scope|success_criteria|non_goals/g) ?? [];
      proof.dir = await page.evaluate(() => document.documentElement.dir);
      await snap('inbox-spec-hr');
      proof.runsAfter = (await rpc('runs.list')).length;
    } finally {
      await journeyContext.close();
    }

    proof.ledgers = {
      positiveControl: combineLedgerWithMeter(positiveLedger, meter.snapshot('positiveControl')),
      safetySelfTest: combineLedgerWithMeter(safetyLedger, meter.snapshot('safetySelfTest')),
      journey: combineLedgerWithMeter(journeyLedger, meter.snapshot('journey')),
    };
    validateR2Evidence(proof.ledgers);

    proof.budgetLocallyFulfilled = budgetLocallyFulfilled;
    assert.equal(proof.dir, ar ? 'rtl' : 'ltr');
    assert.equal(proof.interviewQuestionsAnswered, 7);
    assert(proof.sendButtonHeight >= 44);
    assert.equal(proof.transcriptWhitespace, 'pre-line');
    for (const key of ['sendButtonEdgeClicked', 'transcriptMultilinePreserved', 'specKitMultilinePreserved', 'hrNoPre', 'hrHasHeading', 'hrHasStrong', 'hrHasEmphasis', 'hrHasList', 'hrNoRawMarkdownTokens', 'hrAdvisoryNoteShown', 'hrSuggestedAddShown']) {
      assert.equal(proof[key], true, key);
    }
    for (const key of ['projectsAfter404', 'projectsAfter503', 'runsBefore', 'runsAfter']) {
      assert.equal(proof[key], 0, key);
    }
    assert.equal(proof.projectsAfterRetry, 1);
    assert(proof.ledgers.journey.methodCounts['runs.list'] >= 2);
    assert(proof.budgetLocallyFulfilled >= 1);
    for (const key of ['cardRawTokens', 'consoleErrors', 'pageErrors', 'badRequests']) {
      assert.deepEqual(proof[key], [], key);
    }
    proof.ok = true;
  } catch (error) {
    proof.failure =
      error instanceof assert.AssertionError
        ? `Assertion failed: ${error.message.split('\n')[0]}`
        : error?.message?.startsWith('PREREQUISITE')
          ? error.message
          : `Runner failure: ${error?.message ?? 'unknown'}`;
    process.exitCode = 1;
  } finally {
    clearTimeout(deadline);
    if (browser) await browser.close();
    if (meter) await meter.stop();
    await writeFile(join(runDir, 'summary.json'), `${JSON.stringify(proof, null, 2)}\n`, { flag: 'wx' });
    console.log(JSON.stringify({ ok: proof.ok, mode: proof.mode, locale: proof.locale, browserLaunched: proof.browserLaunched, runDir, failure: proof.failure }));
  }
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isEntrypoint) {
  await runCli();
}
