#!/usr/bin/env node
// Regression test for the "Generate SHA256 checksums" step of
// .github/workflows/release.yml (D-RN-REL-CKSUM-1).
//
// It extracts the step's real `run:` script from the workflow text (no YAML
// dependency, no copy of the script in this file), runs it with bash against a
// temp fixture laid out like the downloaded `artifacts/` tree, and asserts:
//   1. every manifest line is `<sha256>  <basename>` — no `./appimage/` style
//      directory prefix;
//   2. the hashed file set is exactly the shipped set (nested installers, root
//      binaries, SBOMs, a name with spaces) and decoys are not hashed;
//   3. every digest equals an independently computed SHA-256;
//   4. two files sharing a basename make the step fail, and no manifest is left;
//   5. an artifacts tree with nothing to hash still fails.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW = path.join(root, '.github/workflows/release.yml');
const STEP_NAME = 'Generate SHA256 checksums';

let failures = 0;
function check(label, ok, detail = '') {
  if (ok) {
    console.log(`ok   - ${label}`);
  } else {
    failures += 1;
    console.log(`FAIL - ${label}${detail ? `\n       ${detail}` : ''}`);
  }
}

/** Return the dedented `run: |` body of the named workflow step. */
export function extractStepScript(text, stepName) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^\s*-\s+name:\s*/.test(l) && l.includes(stepName));
  if (start < 0) throw new Error(`step not found: ${stepName}`);
  const stepIndent = lines[start].search(/\S/);
  let runIdx = -1;
  for (let i = start + 1; i < lines.length; i += 1) {
    const l = lines[i];
    if (l.trim() !== '' && l.search(/\S/) <= stepIndent) break; // next step
    if (/^\s*run:\s*\|\s*$/.test(l)) {
      runIdx = i;
      break;
    }
  }
  if (runIdx < 0) throw new Error(`no 'run: |' block in step: ${stepName}`);
  const runIndent = lines[runIdx].search(/\S/);
  const body = [];
  let bodyIndent = -1;
  for (let i = runIdx + 1; i < lines.length; i += 1) {
    const l = lines[i];
    if (l.trim() === '') {
      body.push('');
      continue;
    }
    const ind = l.search(/\S/);
    if (ind <= runIndent) break;
    if (bodyIndent < 0) bodyIndent = ind;
    body.push(l.slice(Math.min(bodyIndent, ind)));
  }
  return `${body.join('\n').replace(/\n+$/, '')}\n`;
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function makeFixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'warsha-cksum-'));
  const artifacts = path.join(dir, 'artifacts');
  const content = new Map();
  for (const rel of files) {
    const abs = path.join(artifacts, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const buf = Buffer.from(`fixture bytes for ${rel}\n${crypto.randomBytes(16).toString('hex')}\n`);
    fs.writeFileSync(abs, buf);
    content.set(rel, buf);
  }
  fs.mkdirSync(artifacts, { recursive: true });
  return { dir, artifacts, content };
}

function runStep(script, cwd) {
  return spawnSync('bash', ['-c', script], { cwd, encoding: 'utf8' });
}

const script = extractStepScript(fs.readFileSync(WORKFLOW, 'utf8'), STEP_NAME);
check('extracted a non-trivial run script from release.yml', script.includes('sha256sum') && script.includes('find .'));

const dirs = [];
try {
  // ---- 1-3: happy path --------------------------------------------------
  const shipped = [
    'appimage/Warsha_0.4.0_amd64.AppImage',
    'deb/Warsha_0.4.0_amd64.deb',
    'dmg/Warsha_0.4.0_x64.dmg',
    'msi/Warsha_0.4.0_x64_en-US.msi',
    'nsis/Warsha_0.4.0_x64-setup.exe',
    'rpm/Warsha-0.4.0-1.x86_64.rpm',
    'nsis/Warsha Setup 0.4.0 x64.exe', // a name with spaces
    'sbom-cli.cdx.xml',
    'sbom-daemon.cdx.xml',
    'warsha-x86_64-apple-darwin',
    'warsha-x86_64-pc-windows-msvc.exe',
    'warsha-x86_64-unknown-linux-gnu',
    'warshad-x86_64-apple-darwin',
    'warshad-x86_64-pc-windows-msvc.exe',
    'warshad-x86_64-unknown-linux-gnu',
  ];
  const decoys = ['README.txt', 'appimage/notes.md', 'stale.sha256', 'deb/Warsha_0.4.0_amd64.deb.sig'];
  const fx = makeFixture([...shipped, ...decoys]);
  dirs.push(fx.dir);
  const res = runStep(script, fx.dir);
  check('happy path: step exits 0', res.status === 0, `status=${res.status} stderr=${res.stderr}`);

  const manifestPath = path.join(fx.artifacts, 'checksums.sha256');
  const manifest = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, 'utf8') : '';
  const lines = manifest.split('\n').filter(Boolean);
  const parsed = lines.map((l) => /^([0-9a-f]{64}) [ *](.+)$/.exec(l));
  check('every manifest line is "<sha256>  <name>"', parsed.length > 0 && parsed.every(Boolean), manifest);

  const names = parsed.filter(Boolean).map((m) => m[2]);
  check(
    'no directory prefix on any name (flat basenames)',
    names.length > 0 && names.every((n) => !n.includes('/') && !n.startsWith('.')),
    names.join(' | '),
  );
  check('manifest has no duplicate names', new Set(names).size === names.length);

  const expectedNames = shipped.map((r) => path.basename(r)).sort();
  check(
    'hashed set is exactly the shipped set (decoys excluded, checksums.sha256 not self-listed)',
    JSON.stringify([...names].sort()) === JSON.stringify(expectedNames),
    `got ${JSON.stringify([...names].sort())}`,
  );
  check('name with spaces is listed intact', names.includes('Warsha Setup 0.4.0 x64.exe'));

  const byRel = new Map(shipped.map((r) => [path.basename(r), r]));
  const wrong = parsed
    .filter(Boolean)
    .filter((m) => byRel.has(m[2]) && m[1] !== sha(fx.content.get(byRel.get(m[2]))))
    .map((m) => m[2]);
  check('every digest equals an independently computed SHA-256', wrong.length === 0, `wrong: ${wrong.join(', ')}`);

  // The manifest must verify against a flat directory of the assets (release layout).
  const flat = path.join(fx.dir, 'flat');
  fs.mkdirSync(flat);
  for (const r of shipped) fs.copyFileSync(path.join(fx.artifacts, r), path.join(flat, path.basename(r)));
  fs.copyFileSync(manifestPath, path.join(flat, 'checksums.sha256'));
  const verify = spawnSync('sha256sum', ['-c', 'checksums.sha256'], { cwd: flat, encoding: 'utf8' });
  check('`sha256sum -c` passes in a flat directory of the assets', verify.status === 0, verify.stdout + verify.stderr);

  // ---- 4: duplicate basenames -------------------------------------------
  const dup = makeFixture([
    'deb/Warsha_0.4.0_amd64.deb',
    'other/Warsha_0.4.0_amd64.deb',
    'sbom-cli.cdx.xml',
    'warsha-x86_64-unknown-linux-gnu',
  ]);
  dirs.push(dup.dir);
  const dres = runStep(script, dup.dir);
  check('duplicate basenames: step exits non-zero', dres.status !== 0, `status=${dres.status}`);
  check(
    'duplicate basenames: error names the basename',
    /duplicate/i.test(dres.stdout + dres.stderr) && (dres.stdout + dres.stderr).includes('Warsha_0.4.0_amd64.deb'),
    dres.stdout + dres.stderr,
  );
  check(
    'duplicate basenames: no manifest left behind',
    !fs.existsSync(path.join(dup.artifacts, 'checksums.sha256')),
  );

  // Root-level vs nested duplicate (same basename at different depths) is rejected too.
  const dup2 = makeFixture(['sbom-cli.cdx.xml', 'x/sbom-cli.cdx.xml', 'warsha-x86_64-unknown-linux-gnu']);
  dirs.push(dup2.dir);
  check('root vs nested duplicate basename: step exits non-zero', runStep(script, dup2.dir).status !== 0);

  // ---- 5: nothing to hash ------------------------------------------------
  const empty = makeFixture(['README.txt', 'deb/notes.md']);
  dirs.push(empty.dir);
  check('no shippable files: step exits non-zero', runStep(script, empty.dir).status !== 0);
} finally {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall release checksum checks passed');
