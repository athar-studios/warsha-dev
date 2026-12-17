import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  boundedHttpsFetch,
  HelperError,
  runFetchExtract,
  runPreflight,
  runVerifyPromote,
  sha256File,
  validateDispatchInputs,
  validateEnvironment,
  validateStrictHttpsUrl,
} from './cache-prereq.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CACHE_PREREQ_MJS = path.join(__dirname, 'cache-prereq.mjs');
const EXTRACT_BOUNDED_PY = path.join(__dirname, 'extract-bounded.py');
const RENAME_NOREPLACE_C = path.join(__dirname, 'rename-noreplace.c');
const RENAME_NOREPLACE_BIN = path.join(__dirname, 'rename-noreplace');

function mkTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function generateLocalTlsCerts(dir) {
  const caKey = path.join(dir, 'ca.key');
  const caCert = path.join(dir, 'ca.crt');
  const srvKey = path.join(dir, 'srv.key');
  const srvCsr = path.join(dir, 'srv.csr');
  const srvCert = path.join(dir, 'srv.crt');
  const extCfg = path.join(dir, 'ext.cnf');

  fs.writeFileSync(
    extCfg,
    'subjectAltName=DNS:localhost,IP:127.0.0.1\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n'
  );

  const runSsl = (args) => {
    const res = childProcess.spawnSync('/usr/bin/openssl', args, {
      env: { PATH: '/usr/bin:/bin' },
      encoding: 'utf8',
    });
    if (res.status !== 0) {
      throw new Error(`openssl ${args.join(' ')} failed: ${res.stderr}`);
    }
  };

  runSsl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', caKey, '-out', caCert, '-days', '1', '-subj', '/CN=WarshaLocalTestCA']);
  runSsl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', srvKey, '-out', srvCsr, '-subj', '/CN=127.0.0.1']);
  runSsl(['x509', '-req', '-in', srvCsr, '-CA', caCert, '-CAkey', caKey, '-CAcreateserial', '-out', srvCert, '-days', '1', '-extfile', extCfg]);

  return {
    caPem: fs.readFileSync(caCert, 'utf8'),
    keyPem: fs.readFileSync(srvKey, 'utf8'),
    certPem: fs.readFileSync(srvCert, 'utf8'),
  };
}

function buildZipViaPython(zipPath, entriesSpec) {
  const script = `
import json, stat, sys, zipfile
zip_path = sys.argv[1]
entries = json.load(sys.stdin)
with zipfile.ZipFile(zip_path, "w") as zf:
    for e in entries:
        zi = zipfile.ZipInfo(e["name"])
        zi.compress_type = e.get("compress_type", zipfile.ZIP_DEFLATED)
        if "external_attr" in e:
            zi.external_attr = e["external_attr"]
        elif e.get("is_dir"):
            zi.external_attr = (stat.S_IFDIR | e.get("mode", 0o755)) << 16
        else:
            zi.external_attr = (stat.S_IFREG | e.get("mode", 0o644)) << 16
        if "flag_bits" in e:
            zi.flag_bits = e["flag_bits"]
        if "repeat_count" in e:
            data = bytes([e.get("repeat_byte", 0x41)]) * e["repeat_count"]
        else:
            data = bytes.fromhex(e.get("hex", ""))
        zf.writestr(zi, data)
`;
  const res = childProcess.spawnSync(
    '/usr/bin/python3',
    ['-I', '-S', '-c', script, zipPath],
    { env: { PATH: '/usr/bin:/bin' }, input: JSON.stringify(entriesSpec), encoding: 'utf8' }
  );
  if (res.status !== 0) {
    throw new Error(`buildZipViaPython failed: ${res.error ? res.error.message : res.stderr}`);
  }
}

function createSyntheticFixture(rootDir, serverBaseUrl, opts = {}) {
  const homeDir = path.join(rootDir, 'home');
  const cacheRoot = path.join(rootDir, 'cache', 'ms-playwright');
  const evidenceDir = path.join(rootDir, 'evidence');
  const stagingDir = path.join(evidenceDir, 'stage');
  const mockPkgDir = path.join(rootDir, 'mock-playwright');
  fs.mkdirSync(homeDir, { recursive: true, mode: 0o755 });
  fs.mkdirSync(path.dirname(cacheRoot), { recursive: true, mode: 0o755 });
  fs.mkdirSync(evidenceDir, { recursive: true, mode: 0o755 });
  fs.mkdirSync(mockPkgDir, { recursive: true, mode: 0o755 });

  const cliPath = path.join(mockPkgDir, 'cli.js');
  const browsersJsonPath = path.join(mockPkgDir, 'browsers.json');
  const cliStdout = `browser: chromium version 131.0.6778.33\n  Install location: ${cacheRoot}/chromium-1148\n`;
  const expectedDryRunSha256 = crypto.createHash('sha256').update(cliStdout, 'utf8').digest('hex');
  fs.writeFileSync(
    cliPath,
    `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(cliStdout)});\n`,
    { mode: 0o755 }
  );
  fs.writeFileSync(browsersJsonPath, JSON.stringify({ browsers: [{ name: 'chromium', revision: '1148' }] }, null, 2));

  const cliHash = sha256File(cliPath);
  const browsersHash = sha256File(browsersJsonPath);

  const targets = opts.targets || [
    {
      id: '1.49.1:chromium:1148',
      version: '1.49.1',
      name: 'chromium',
      revision: '1148',
      destination: path.join(cacheRoot, 'chromium-1148'),
      urls: [`${serverBaseUrl}/builds/chromium/1148/chromium-linux.zip`],
      selectedUrl: `${serverBaseUrl}/builds/chromium/1148/chromium-linux.zip`,
      preApprovedRedirects: [`${serverBaseUrl}/mirror/chromium-linux.zip`],
    },
    {
      id: '1.49.1:ffmpeg:1010',
      version: '1.49.1',
      name: 'ffmpeg',
      revision: '1010',
      destination: path.join(cacheRoot, 'ffmpeg-1010'),
      urls: [`${serverBaseUrl}/builds/ffmpeg/1010/ffmpeg-linux.zip`],
      selectedUrl: `${serverBaseUrl}/builds/ffmpeg/1010/ffmpeg-linux.zip`,
      preApprovedRedirects: [],
    },
  ];

  const planPath = path.join(rootDir, 'PLAN.fixture.json');
  fs.writeFileSync(
    planPath,
    JSON.stringify(
      {
        schema: 'warsha-plan/v1',
        run_id: '2026-12-17-exact-chromium-prerequisite',
        revision: 3,
        targets: targets.map((t) => ({
          version: t.version,
          name: t.name,
          revision: t.revision,
          destination: t.destination,
          urls: t.urls,
        })),
      },
      null,
      2
    )
  );
  const planHash = sha256File(planPath);

  const nodeHash = sha256File('/usr/bin/node');
  const pythonRealPath = fs.realpathSync('/usr/bin/python3');
  const pythonHash = sha256File(pythonRealPath);
  const pythonClosure = {};
  for (const modPath of [
    '/usr/lib/python3.14/os.py',
    '/usr/lib/python3.14/json/__init__.py',
    '/usr/lib/python3.14/zipfile/__init__.py',
  ]) {
    pythonClosure[modPath] = sha256File(modPath).sha256;
  }

  const originalPinsPath = path.join(rootDir, 'original-pins.fixture.json');
  fs.writeFileSync(
    originalPinsPath,
    JSON.stringify(
      {
        node: { path: '/usr/bin/node', sha256: nodeHash.sha256, bytes: nodeHash.bytes },
        sets: [
          {
            version: '1.49.1',
            cli: cliPath,
            cliSha256: cliHash.sha256,
            browsersJson: { path: browsersJsonPath, sha256: browsersHash.sha256, bytes: browsersHash.bytes },
            packageClosure: [
              {
                root: mockPkgDir,
                name: 'mock-playwright',
                files: {
                  'cli.js': { sha256: cliHash.sha256, bytes: cliHash.bytes, mode: 0o755 },
                  'browsers.json': { sha256: browsersHash.sha256, bytes: browsersHash.bytes, mode: 0o644 },
                },
              },
            ],
          },
        ],
      },
      null,
      2
    )
  );
  const pinsHash = sha256File(originalPinsPath);

  const inputsPath = path.join(rootDir, 'dispatch-inputs.json');
  const inputsObj = {
    schema: 'warsha-chromium-prereq-dispatch/v1',
    plan: { path: planPath, sha256: planHash.sha256 },
    originalPins: { path: originalPinsPath, sha256: pinsHash.sha256 },
    runtime: {
      node: { path: '/usr/bin/node', sha256: nodeHash.sha256 },
      python: { path: '/usr/bin/python3', realpath: pythonRealPath, sha256: pythonHash.sha256, args: ['-I', '-S'] },
      pythonClosure,
      helpers: {
        cachePrereqMjs: { path: CACHE_PREREQ_MJS, sha256: sha256File(CACHE_PREREQ_MJS).sha256 },
        extractBoundedPy: { path: EXTRACT_BOUNDED_PY, sha256: sha256File(EXTRACT_BOUNDED_PY).sha256 },
        renameNoreplaceC: { path: RENAME_NOREPLACE_C, sha256: sha256File(RENAME_NOREPLACE_C).sha256 },
        renameNoreplace: { path: RENAME_NOREPLACE_BIN, sha256: sha256File(RENAME_NOREPLACE_BIN).sha256 },
      },
    },
    trustAcceptance: {
      acceptedByReviewer: true,
      tlsObservedProvenanceOnly: true,
      applicationAdmittedByteCapSemanticsAccepted: true,
      publisherChecksumExpectedSha256: null,
      publisherChecksumExpectedBytes: null,
    },
    visibility: { status: 'RRES_UNRESOLVED_NOT_AUTHORIZED' },
    stagingDir,
    cacheRoot,
    playwrightSets: [
      {
        version: '1.49.1',
        cli: cliPath,
        cliSha256: cliHash.sha256,
        browsersJsonPath,
        browsersJsonSha256: browsersHash.sha256,
        expectedDryRunSha256,
      },
    ],
    targets,
    budget: opts.budget || undefined,
  };
  fs.writeFileSync(inputsPath, JSON.stringify(inputsObj, null, 2));

  return {
    homeDir,
    cacheRoot,
    evidenceDir,
    stagingDir,
    planPath,
    originalPinsPath,
    inputsPath,
    cliPath,
    mockPkgDir,
  };
}

async function startHttpsServer(certs, handler) {
  const server = https.createServer({ key: certs.keyPem, cert: certs.certPem }, handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    server,
    baseUrl: `https://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('E2E happy path: preflight -> fetch-extract (with approved redirect) -> verify-promote preserves preexisting cache and RRES unresolved', async (t) => {
  const tmp = mkTempDir('prereq-e2e-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const certs = generateLocalTlsCerts(tmp);
  const zip1 = path.join(tmp, 'chromium-1148.zip');
  const zip2 = path.join(tmp, 'ffmpeg-1010.zip');
  buildZipViaPython(zip1, [
    { name: 'chrome-linux/', is_dir: true, mode: 0o755 },
    { name: 'chrome-linux/chrome', hex: Buffer.from('#!/bin/sh\necho ok\n').toString('hex'), mode: 0o4755 },
    { name: 'chrome-linux/resources.pak', hex: Buffer.from('pakdata').toString('hex'), mode: 0o777 },
  ]);
  buildZipViaPython(zip2, [
    { name: 'ffmpeg-linux', hex: Buffer.from('ffmpegbin').toString('hex'), mode: 0o755 },
  ]);
  const zip1Bytes = fs.readFileSync(zip1);
  const zip2Bytes = fs.readFileSync(zip2);
  const zip1Sha = crypto.createHash('sha256').update(zip1Bytes).digest('hex');

  const srv = await startHttpsServer(certs, (req, res) => {
    if (req.url === '/builds/chromium/1148/chromium-linux.zip') {
      res.writeHead(302, { Location: '/mirror/chromium-linux.zip' });
      res.end();
      return;
    }
    if (req.url === '/mirror/chromium-linux.zip') {
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(zip1Bytes.length) });
      res.end(zip1Bytes);
      return;
    }
    if (req.url === '/builds/ffmpeg/1010/ffmpeg-linux.zip') {
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(zip2Bytes.length) });
      res.end(zip2Bytes);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  t.after(() => srv.close());

  const fx = createSyntheticFixture(tmp, srv.baseUrl);
  // Pre-existing unrelated directory inside temp cacheRoot must survive untouched
  fs.mkdirSync(path.join(fx.cacheRoot, 'webkit-9999'), { recursive: true, mode: 0o755 });
  fs.writeFileSync(path.join(fx.cacheRoot, 'webkit-9999', 'keep.txt'), 'keep');

  const overrides = {
    allowNonStandardPlanAndPins: true,
    allowLoopbackPorts: true,
    tlsCaPem: certs.caPem,
    cacheRootOverride: fx.cacheRoot,
    homeDirOverride: fx.homeDir,
  };

  const preRes = await runPreflight({ inputsPath: fx.inputsPath, evidenceDir: fx.evidenceDir }, overrides);
  assert.equal(preRes.ok, true);
  assert.equal(preRes.noreplaceCheck.eexistVerified, true);
  assert.equal(preRes.visibilityStatus, 'RRES_UNRESOLVED_NOT_AUTHORIZED');

  const feRes = await runFetchExtract({ inputsPath: fx.inputsPath, evidenceDir: fx.evidenceDir }, overrides);
  assert.equal(feRes.ok, true);
  assert.equal(feRes.targets[0].observedSha256, zip1Sha);
  assert.equal(feRes.targets[0].hops.length, 1);
  assert.equal(feRes.targets[0].hops[0].decision, 'APPROVED');

  const vpRes = await runVerifyPromote({ inputsPath: fx.inputsPath, evidenceDir: fx.evidenceDir }, overrides);
  assert.equal(vpRes.ok, true);
  assert.equal(vpRes.verdict.status, 'HOST_CACHE_READY_ONLY');
  assert.equal(vpRes.verdict.hostCacheReady, true);
  assert.equal(vpRes.verdict.rresVisibilityStatus, 'RRES_UNRESOLVED_NOT_AUTHORIZED');
  assert.equal(vpRes.verdict.publisherChecksumVerified, false);
  assert.equal(vpRes.verdict.browserLaunchTested, false);
  assert.equal(vpRes.verdict.dependenciesValidated, false);

  // Verify modes sanitized (no setuid on chrome, 0644 on resources.pak) and INSTALLATION_COMPLETE provenance
  const chromeStat = fs.lstatSync(path.join(fx.cacheRoot, 'chromium-1148', 'chrome-linux', 'chrome'));
  assert.equal(chromeStat.mode & 0o7777, 0o755);
  const pakStat = fs.lstatSync(path.join(fx.cacheRoot, 'chromium-1148', 'chrome-linux', 'resources.pak'));
  assert.equal(pakStat.mode & 0o7777, 0o644);
  const marker = JSON.parse(fs.readFileSync(path.join(fx.cacheRoot, 'chromium-1148', 'INSTALLATION_COMPLETE'), 'utf8'));
  assert.equal(marker.provenance, 'helper_bounded_offline_extraction');
  assert.equal(marker.publisherChecksumVerified, false);
  assert.equal(fs.readFileSync(path.join(fx.cacheRoot, 'webkit-9999', 'keep.txt'), 'utf8'), 'keep');
});

test('URL validation rejects http, non-443 port, userinfo, fragment, and unapproved candidate URL', () => {
  assert.throws(() => validateStrictHttpsUrl('http://cdn.playwright.dev/a.zip'), (e) => e.code === 'NON_HTTPS_URL');
  assert.throws(() => validateStrictHttpsUrl('https://cdn.playwright.dev:8443/a.zip'), (e) => e.code === 'NON_443_PORT_FORBIDDEN');
  assert.throws(() => validateStrictHttpsUrl('https://user:pw@cdn.playwright.dev/a.zip'), (e) => e.code === 'URL_USERINFO_FORBIDDEN');
  assert.throws(() => validateStrictHttpsUrl('https://cdn.playwright.dev/a.zip#frag'), (e) => e.code === 'URL_FRAGMENT_FORBIDDEN');
});

test('Network fetch rejects unknown redirect, >3 redirect hops, compressed gzip, and untrusted TLS cert', async (t) => {
  const tmp = mkTempDir('prereq-net-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const certs = generateLocalTlsCerts(tmp);

  let mode = 'unknown-redir';
  const srv = await startHttpsServer(certs, (req, res) => {
    if (mode === 'unknown-redir') {
      res.writeHead(302, { Location: '/evil-unapproved.zip' });
      res.end('should-not-read');
    } else if (mode === 'too-many-hops') {
      const hopNum = Number((req.url.match(/hop=(\d+)/) || [, '0'])[1]);
      res.writeHead(302, { Location: `/loop?hop=${hopNum + 1}` });
      res.end();
    } else if (mode === 'gzip') {
      res.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Length': '5' });
      res.end('12345');
    }
  });
  t.after(() => srv.close());

  const makeLedger = () => ({ networkBodyBytesTotal: 0, stagedTotalBytes: 0, aggregateFetchSeconds: 0, activeSecondsTotal: 0 });
  const budget = {
    network_body_bytes_total: 10000,
    network_body_bytes_per_archive: 5000,
    max_staged_total_bytes: 20000,
    max_http_redirects_per_archive: 3,
    socket_idle_timeout_seconds: 5,
    per_archive_seconds: 10,
    aggregate_fetch_seconds: 60,
    total_active_seconds: 60,
  };

  mode = 'unknown-redir';
  await assert.rejects(
    boundedHttpsFetch({
      initialUrl: `${srv.baseUrl}/start`,
      allowedRedirects: new Set([`${srv.baseUrl}/approved`]),
      archivePath: path.join(tmp, 'a1.zip'),
      budget,
      ledger: makeLedger(),
      saveLedgerFn: () => {},
      allowLoopbackPorts: true,
      tlsCaPem: certs.caPem,
    }),
    (e) => e.code === 'UNKNOWN_REDIRECT_REJECTED'
  );

  mode = 'too-many-hops';
  await assert.rejects(
    boundedHttpsFetch({
      initialUrl: `${srv.baseUrl}/loop?hop=0`,
      allowedRedirects: new Set([
        `${srv.baseUrl}/loop?hop=1`,
        `${srv.baseUrl}/loop?hop=2`,
        `${srv.baseUrl}/loop?hop=3`,
        `${srv.baseUrl}/loop?hop=4`,
      ]),
      archivePath: path.join(tmp, 'a2.zip'),
      budget,
      ledger: makeLedger(),
      saveLedgerFn: () => {},
      allowLoopbackPorts: true,
      tlsCaPem: certs.caPem,
    }),
    (e) => e.code === 'TOO_MANY_REDIRECTS'
  );

  mode = 'gzip';
  await assert.rejects(
    boundedHttpsFetch({
      initialUrl: `${srv.baseUrl}/gz`,
      allowedRedirects: new Set(),
      archivePath: path.join(tmp, 'a3.zip'),
      budget,
      ledger: makeLedger(),
      saveLedgerFn: () => {},
      allowLoopbackPorts: true,
      tlsCaPem: certs.caPem,
    }),
    (e) => e.code === 'COMPRESSED_CONTENT_ENCODING_REJECTED'
  );

  // Default TLS (no test CA) must reject self-signed server cert
  await assert.rejects(
    boundedHttpsFetch({
      initialUrl: `${srv.baseUrl}/gz`,
      allowedRedirects: new Set(),
      archivePath: path.join(tmp, 'a4.zip'),
      budget,
      ledger: makeLedger(),
      saveLedgerFn: () => {},
      allowLoopbackPorts: true,
      tlsCaPem: null,
    }),
    (e) => e.code === 'HTTPS_REQUEST_ERROR'
  );
});

test('Pre-write chunked cap, Content-Length cap, error-body counting, EOF mismatch, timeouts, and no auto-retry', async (t) => {
  const tmp = mkTempDir('prereq-caps-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const certs = generateLocalTlsCerts(tmp);

  let mode = 'chunked-overflow';
  const srv = await startHttpsServer(certs, (req, res) => {
    if (mode === 'chunked-overflow') {
      res.writeHead(200, { 'Transfer-Encoding': 'chunked' });
      res.write(Buffer.alloc(300, 0x41));
      setTimeout(() => {
        if (!res.destroyed) {
          res.write(Buffer.alloc(300, 0x42));
          res.end();
        }
      }, 20);
    } else if (mode === 'cl-overflow') {
      res.writeHead(200, { 'Content-Length': '9999' });
      res.end('abc');
    } else if (mode === 'err-body-small') {
      res.writeHead(500, { 'Content-Length': '120' });
      res.end(Buffer.alloc(120, 0x45));
    } else if (mode === 'err-body-huge') {
      res.writeHead(502, { 'Transfer-Encoding': 'chunked' });
      res.write(Buffer.alloc(600, 0x45));
      res.end();
    } else if (mode === 'premature-eof') {
      res.writeHead(200, { 'Content-Length': '500' });
      res.write(Buffer.alloc(100, 0x43));
      setTimeout(() => req.socket.destroy(), 15);
    } else if (mode === 'idle-hang') {
      res.writeHead(200, { 'Transfer-Encoding': 'chunked' });
      res.write('partial');
      // Never send more or end -> triggers socket idle timeout
    }
  });
  t.after(() => srv.close());

  const budget = {
    network_body_bytes_total: 800,
    network_body_bytes_per_archive: 500,
    max_staged_total_bytes: 2000,
    max_http_redirects_per_archive: 3,
    socket_idle_timeout_seconds: 0.25,
    per_archive_seconds: 2,
    aggregate_fetch_seconds: 60,
    total_active_seconds: 60,
  };

  // 1. Chunked pre-write cap: 300B written, second 300B chunk rejected BEFORE writing
  mode = 'chunked-overflow';
  const ledger1 = { networkBodyBytesTotal: 0, stagedTotalBytes: 0, aggregateFetchSeconds: 0, activeSecondsTotal: 0 };
  const chunkedArchive = path.join(tmp, 'chunked.zip');
  await assert.rejects(
    boundedHttpsFetch({
      initialUrl: `${srv.baseUrl}/c`,
      allowedRedirects: new Set(),
      archivePath: chunkedArchive,
      budget,
      ledger: ledger1,
      saveLedgerFn: () => {},
      allowLoopbackPorts: true,
      tlsCaPem: certs.caPem,
    }),
    (e) => e.code === 'ARCHIVE_BODY_CAP_EXCEEDED'
  );
  assert.equal(fs.statSync(chunkedArchive).size, 300);
  assert.equal(ledger1.networkBodyBytesTotal, 300);

  // 2. Content-Length pre-accept cap
  mode = 'cl-overflow';
  const clArchive = path.join(tmp, 'cl.zip');
  await assert.rejects(
    boundedHttpsFetch({
      initialUrl: `${srv.baseUrl}/cl`,
      allowedRedirects: new Set(),
      archivePath: clArchive,
      budget,
      ledger: ledger1,
      saveLedgerFn: () => {},
      allowLoopbackPorts: true,
      tlsCaPem: certs.caPem,
    }),
    (e) => e.code === 'CONTENT_LENGTH_CAP_EXCEEDED'
  );
  assert.equal(fs.existsSync(clArchive), false);

  // 3. Error body counted against persistent networkBodyBytesTotal
  mode = 'err-body-small';
  await assert.rejects(
    boundedHttpsFetch({
      initialUrl: `${srv.baseUrl}/e1`,
      allowedRedirects: new Set(),
      archivePath: path.join(tmp, 'e1.zip'),
      budget,
      ledger: ledger1,
      saveLedgerFn: () => {},
      allowLoopbackPorts: true,
      tlsCaPem: certs.caPem,
    }),
    (e) => e.code === 'HTTP_ERROR_STATUS'
  );
  assert.equal(ledger1.networkBodyBytesTotal, 420);

  // 4. Oversized error body rejected BEFORE admitting
  mode = 'err-body-huge';
  await assert.rejects(
    boundedHttpsFetch({
      initialUrl: `${srv.baseUrl}/e2`,
      allowedRedirects: new Set(),
      archivePath: path.join(tmp, 'e2.zip'),
      budget,
      ledger: ledger1,
      saveLedgerFn: () => {},
      allowLoopbackPorts: true,
      tlsCaPem: certs.caPem,
    }),
    (e) => e.code === 'ERROR_BODY_CAP_EXCEEDED'
  );

  // 5. Premature EOF rejected
  mode = 'premature-eof';
  await assert.rejects(
    boundedHttpsFetch({
      initialUrl: `${srv.baseUrl}/eof`,
      allowedRedirects: new Set(),
      archivePath: path.join(tmp, 'eof.zip'),
      budget,
      ledger: { networkBodyBytesTotal: 0, stagedTotalBytes: 0, aggregateFetchSeconds: 0, activeSecondsTotal: 0 },
      saveLedgerFn: () => {},
      allowLoopbackPorts: true,
      tlsCaPem: certs.caPem,
    }),
    (e) =>
      e.code === 'INCOMPLETE_TRANSFER' ||
      e.code === 'HTTPS_REQUEST_ERROR' ||
      e.code === 'RESPONSE_STREAM_ERROR' ||
      e.code === 'CONTENT_LENGTH_MISMATCH'
  );

  // 6. Socket idle timeout
  mode = 'idle-hang';
  await assert.rejects(
    boundedHttpsFetch({
      initialUrl: `${srv.baseUrl}/hang`,
      allowedRedirects: new Set(),
      archivePath: path.join(tmp, 'hang.zip'),
      budget,
      ledger: { networkBodyBytesTotal: 0, stagedTotalBytes: 0, aggregateFetchSeconds: 0, activeSecondsTotal: 0 },
      saveLedgerFn: () => {},
      allowLoopbackPorts: true,
      tlsCaPem: certs.caPem,
    }),
    (e) => e.code === 'SOCKET_IDLE_TIMEOUT'
  );

  // 7. No automatic retry across persistent attemptsPerTarget in runFetchExtract
  const srv2 = await startHttpsServer(certs, (req, res) => {
    res.writeHead(500, { 'Content-Length': '4' });
    res.end('fail');
  });
  t.after(() => srv2.close());
  const fxDir = path.join(tmp, 'noretry');
  fs.mkdirSync(fxDir);
  const fx = createSyntheticFixture(fxDir, srv2.baseUrl);
  const overrides = {
    allowNonStandardPlanAndPins: true,
    allowLoopbackPorts: true,
    tlsCaPem: certs.caPem,
    cacheRootOverride: fx.cacheRoot,
    homeDirOverride: fx.homeDir,
  };
  await runPreflight({ inputsPath: fx.inputsPath, evidenceDir: fx.evidenceDir }, overrides);
  await assert.rejects(
    runFetchExtract({ inputsPath: fx.inputsPath, evidenceDir: fx.evidenceDir }, overrides),
    (e) => e.code === 'HTTP_ERROR_STATUS'
  );
  // Reset staging empty to simulate repair attempt without resetting counters -> must refuse auto-retry
  fs.rmSync(fx.stagingDir, { recursive: true, force: true });
  fs.mkdirSync(fx.stagingDir, { mode: 0o700 });
  await assert.rejects(
    runFetchExtract({ inputsPath: fx.inputsPath, evidenceDir: fx.evidenceDir }, overrides),
    (e) => e.code === 'ARCHIVE_ATTEMPT_LIMIT_EXCEEDED'
  );
});

test('extract-bounded.py rejects traversal, symlink, special, duplicate, collision, CRC mismatch, entry limit, and zip bomb', async (t) => {
  const tmp = mkTempDir('prereq-zip-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const fx = createSyntheticFixture(tmp, 'https://127.0.0.1', {
    budget: {
      max_entry_uncompressed_bytes: 1024,
      max_staged_extracted_bytes: 2048,
      max_staged_total_bytes: 4096,
      max_zip_entries_per_archive: 5,
      max_zip_entries_total: 10,
    },
  });

  const runPy = (zipPath, destPath, ledgerPath) =>
    childProcess.spawnSync(
      '/usr/bin/python3',
      ['-I', '-S', EXTRACT_BOUNDED_PY, '--archive', zipPath, '--dest', destPath, '--ledger', ledgerPath, '--inputs', fx.inputsPath, '--target', '1.49.1:ffmpeg:1010'],
      { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' }
    );

  const badCases = [
    { name: 'traversal', entries: [{ name: '../escape.txt', hex: '61' }], code: 'UNSAFE_SEGMENT' },
    { name: 'absolute', entries: [{ name: '/etc/passwd', hex: '61' }], code: 'ABSOLUTE_PATH' },
    { name: 'backslash', entries: [{ name: 'a\\b', hex: '61' }], code: 'BACKSLASH_PATH' },
    { name: 'drive', entries: [{ name: 'C:foo', hex: '61' }], code: 'DRIVE_PATH' },
    { name: 'symlink', entries: [{ name: 'sym', external_attr: ((0o120777) << 16) >>> 0, hex: '2f657463' }], code: 'SPECIAL_ENTRY_REJECTED' },
    { name: 'fifo', entries: [{ name: 'pipe', external_attr: (0o010644) << 16, hex: '' }], code: 'SPECIAL_ENTRY_REJECTED' },
    { name: 'duplicate', entries: [{ name: 'a.txt', hex: '61' }, { name: 'a.txt', hex: '62' }], code: 'DUPLICATE_PATH' },
    { name: 'collision', entries: [{ name: 'dir', hex: '61' }, { name: 'dir/file', hex: '62' }], code: 'FILE_DIR_COLLISION' },
    { name: 'spoofed-marker', entries: [{ name: 'INSTALLATION_COMPLETE', hex: '7b7d' }], code: 'RESERVED_MARKER_IN_ZIP' },
    { name: 'bzip2-method', entries: [{ name: 'ffmpeg-linux', compress_type: 12, hex: '61' }], code: 'UNSUPPORTED_COMPRESSION' },
    {
      name: 'entry-count',
      entries: Array.from({ length: 6 }, (_, i) => ({ name: `f${i}.txt`, hex: '61' })),
      code: 'ENTRY_LIMIT_EXCEEDED',
    },
  ];

  for (const c of badCases) {
    const zp = path.join(tmp, `${c.name}.zip`);
    const dest = path.join(tmp, `dest-${c.name}`);
    const ledger = path.join(tmp, `ledger-${c.name}.json`);
    buildZipViaPython(zp, c.entries);
    const res = runPy(zp, dest, ledger);
    assert.notEqual(res.status, 0, `${c.name} should fail`);
    assert.match(res.stderr, new RegExp(c.code), `${c.name} expected ${c.code}, got ${res.stderr}`);
    assert.equal(fs.existsSync(dest), false, `${c.name} must fail central directory precheck BEFORE creating dest`);
  }

  // Encrypted entry (patch central directory + local header flag_bits |= 0x1 because ZipFile.writestr resets flag_bits)
  const encZip = path.join(tmp, 'encrypted.zip');
  buildZipViaPython(encZip, [{ name: 'ffmpeg-linux', hex: '61' }]);
  const encBuf = Buffer.from(fs.readFileSync(encZip));
  encBuf.writeUInt16LE(encBuf.readUInt16LE(6) | 0x1, 6);
  const encCd = encBuf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.ok(encCd > 0);
  encBuf.writeUInt16LE(encBuf.readUInt16LE(encCd + 8) | 0x1, encCd + 8);
  fs.writeFileSync(encZip, encBuf);
  const encRes = runPy(encZip, path.join(tmp, 'dest-encrypted'), path.join(tmp, 'ledger-encrypted.json'));
  assert.notEqual(encRes.status, 0);
  assert.match(encRes.stderr, /ENCRYPTED_ENTRY/);

  // Corrupted CRC check
  const crcZip = path.join(tmp, 'badcrc.zip');
  buildZipViaPython(crcZip, [{ name: 'ffmpeg-linux', hex: Buffer.from('hello world').toString('hex') }]);
  const raw = fs.readFileSync(crcZip);
  // Flip a byte inside the compressed payload area (near start of local file data)
  const payloadIdx = raw.indexOf(Buffer.from('ffmpeg-linux')) + 'ffmpeg-linux'.length + 2;
  raw[payloadIdx] ^= 0xff;
  fs.writeFileSync(crcZip, raw);
  const crcRes = runPy(crcZip, path.join(tmp, 'dest-crc'), path.join(tmp, 'ledger-crc.json'));
  assert.notEqual(crcRes.status, 0);

  // Zip bomb 1 (truthful central directory header > cap): rejected pre-extract BEFORE creating dest
  const bombTruthfulZip = path.join(tmp, 'bomb-truthful.zip');
  buildZipViaPython(bombTruthfulZip, [{ name: 'ffmpeg-linux', repeat_byte: 0x41, repeat_count: 200000 }]);
  const bombTruthfulDest = path.join(tmp, 'dest-bomb-truthful');
  const bombTruthfulRes = runPy(bombTruthfulZip, bombTruthfulDest, path.join(tmp, 'ledger-bomb-truthful.json'));
  assert.notEqual(bombTruthfulRes.status, 0);
  assert.match(bombTruthfulRes.stderr, /DECLARED_ENTRY_SIZE_EXCEEDED/);
  assert.equal(fs.existsSync(bombTruthfulDest), false);

  // Zip bomb 2 (lying header file_size=10 over 200000B deflated stream): ZipExtFile bounds decompression to 10B and fails CRC
  const bombZip = path.join(tmp, 'bomb.zip');
  const bombBuf = Buffer.from(fs.readFileSync(bombTruthfulZip));
  assert.equal(bombBuf.readUInt32LE(22), 200000);
  bombBuf.writeUInt32LE(10, 22);
  const cdIdx = bombBuf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.ok(cdIdx > 0);
  assert.equal(bombBuf.readUInt32LE(cdIdx + 24), 200000);
  bombBuf.writeUInt32LE(10, cdIdx + 24);
  fs.writeFileSync(bombZip, bombBuf);

  const bombDest = path.join(tmp, 'dest-bomb');
  const bombLedger = path.join(tmp, 'ledger-bomb.json');
  const bombRes = runPy(bombZip, bombDest, bombLedger);
  assert.notEqual(bombRes.status, 0);
  assert.match(bombRes.stderr, /BAD_ZIP_OR_CRC/);
  assert.ok(fs.statSync(path.join(bombDest, 'ffmpeg-linux')).size <= 10);
});

test('Real CLI enforces NODE_OPTIONS, .bin wrapper exclusion, pin drift, RRES status, and preexisting target rejection', async (t) => {
  const tmp = mkTempDir('prereq-cli-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const fx = createSyntheticFixture(tmp, 'https://127.0.0.1');

  // 1. NODE_OPTIONS rejected
  const envFail = childProcess.spawnSync(
    '/usr/bin/node',
    [CACHE_PREREQ_MJS, 'preflight', '--inputs', fx.inputsPath, '--evidence', fx.evidenceDir],
    {
      env: { HOME: fx.homeDir, PATH: '/usr/bin:/bin', NODE_OPTIONS: '--max-old-space-size=512' },
      encoding: 'utf8',
    }
  );
  assert.notEqual(envFail.status, 0);
  assert.match(envFail.stderr, /FORBIDDEN_ENV_VAR/);

  // 2. .bin wrapper rejected in validateDispatchInputs
  const binInputsPath = path.join(tmp, 'bin-inputs.json');
  const binInputs = JSON.parse(fs.readFileSync(fx.inputsPath, 'utf8'));
  binInputs.playwrightSets[0].cli = '/home/moe/Downloads/Warsha/node_modules/@playwright/test/node_modules/.bin/playwright';
  fs.writeFileSync(binInputsPath, JSON.stringify(binInputs));
  assert.throws(
    () => validateDispatchInputs(binInputsPath, { allowNonStandardPlanAndPins: true, allowLoopbackPorts: true, cacheRootOverride: fx.cacheRoot }),
    (e) => e.code === 'FORBIDDEN_BIN_WRAPPER'
  );

  // 3. Pin drift rejected
  const driftedInputsPath = path.join(tmp, 'drift-inputs.json');
  const driftInputs = JSON.parse(fs.readFileSync(fx.inputsPath, 'utf8'));
  driftInputs.runtime.helpers.extractBoundedPy.sha256 = '0'.repeat(64);
  fs.writeFileSync(driftedInputsPath, JSON.stringify(driftInputs));
  assert.throws(
    () => validateDispatchInputs(driftedInputsPath, { allowNonStandardPlanAndPins: true, allowLoopbackPorts: true, cacheRootOverride: fx.cacheRoot }),
    (e) => e.code === 'PIN_DRIFT'
  );

  // 4. RRES visibility alteration rejected
  const rresInputsPath = path.join(tmp, 'rres-inputs.json');
  const rresInputs = JSON.parse(fs.readFileSync(fx.inputsPath, 'utf8'));
  rresInputs.visibility.status = 'READY';
  fs.writeFileSync(rresInputsPath, JSON.stringify(rresInputs));
  assert.throws(
    () => validateDispatchInputs(rresInputsPath, { allowNonStandardPlanAndPins: true, allowLoopbackPorts: true, cacheRootOverride: fx.cacheRoot }),
    (e) => e.code === 'RRES_VISIBILITY_MISMATCH'
  );

  // 5. Preexisting target path rejected by runPreflight
  fs.mkdirSync(path.join(fx.cacheRoot, 'chromium-1148'), { recursive: true });
  await assert.rejects(
    runPreflight(
      { inputsPath: fx.inputsPath, evidenceDir: fx.evidenceDir },
      { allowNonStandardPlanAndPins: true, allowLoopbackPorts: true, cacheRootOverride: fx.cacheRoot, homeDirOverride: fx.homeDir }
    ),
    (e) => e.code === 'TARGET_ALREADY_EXISTS'
  );

  // 6. validateEnvironment rejects non-/usr/bin/node
  assert.throws(
    () => validateEnvironment({ PATH: '/usr/bin:/bin' }, '/tmp/fake-node', []),
    (e) => e.code === 'INVALID_NODE_BINARY' || e.code === 'ENOENT' || e.code === undefined
  );

  // 7. Unapproved selectedUrl outside PLAN candidate URLs rejected
  const badUrlInputsPath = path.join(tmp, 'badurl-inputs.json');
  const badUrlInputs = JSON.parse(fs.readFileSync(fx.inputsPath, 'utf8'));
  badUrlInputs.targets[0].selectedUrl = 'https://127.0.0.1/evil-not-in-plan.zip';
  fs.writeFileSync(badUrlInputsPath, JSON.stringify(badUrlInputs));
  assert.throws(
    () => validateDispatchInputs(badUrlInputsPath, { allowNonStandardPlanAndPins: true, allowLoopbackPorts: true, cacheRootOverride: fx.cacheRoot }),
    (e) => e.code === 'UNAPPROVED_SELECTED_URL'
  );

  // 8. stagingDir inside cacheRoot rejected
  const stageInCachePath = path.join(tmp, 'stageincache-inputs.json');
  const stageInCache = JSON.parse(fs.readFileSync(fx.inputsPath, 'utf8'));
  stageInCache.stagingDir = path.join(fx.cacheRoot, 'stage');
  fs.writeFileSync(stageInCachePath, JSON.stringify(stageInCache));
  assert.throws(
    () => validateDispatchInputs(stageInCachePath, { allowNonStandardPlanAndPins: true, allowLoopbackPorts: true, cacheRootOverride: fx.cacheRoot }),
    (e) => e.code === 'STAGING_INSIDE_CACHE'
  );
});

test('RENAME_NOREPLACE EEXIST collision & partial promotion marks NOT_READY without deleting promoted dir', async (t) => {
  const tmp = mkTempDir('prereq-promote-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // Direct rename-noreplace binary EEXIST test against dir and symlink
  const directSrc = path.join(tmp, 'direct-src');
  const directDstDir = path.join(tmp, 'direct-dst-dir');
  const directDstSym = path.join(tmp, 'direct-dst-sym');
  fs.mkdirSync(directSrc);
  fs.writeFileSync(path.join(directSrc, 'marker'), 'new');
  fs.mkdirSync(directDstDir);
  fs.writeFileSync(path.join(directDstDir, 'marker'), 'old');
  fs.symlinkSync('/nonexistent-target', directDstSym);

  const c1 = childProcess.spawnSync(RENAME_NOREPLACE_BIN, [directSrc, directDstDir], { env: {}, encoding: 'utf8' });
  assert.equal(c1.status, 17);
  assert.match(c1.stderr, /EEXIST/);
  assert.equal(fs.readFileSync(path.join(directDstDir, 'marker'), 'utf8'), 'old');

  const c2 = childProcess.spawnSync(RENAME_NOREPLACE_BIN, [directSrc, directDstSym], { env: {}, encoding: 'utf8' });
  assert.equal(c2.status, 17);
  assert.match(c2.stderr, /EEXIST/);

  // Partial promotion NOT_READY honesty test
  const certs = generateLocalTlsCerts(tmp);
  const zip1 = path.join(tmp, 'chromium-1148.zip');
  const zip2 = path.join(tmp, 'ffmpeg-1010.zip');
  buildZipViaPython(zip1, [
    { name: 'chrome-linux/', is_dir: true, mode: 0o755 },
    { name: 'chrome-linux/chrome', hex: Buffer.from('chrome').toString('hex'), mode: 0o755 },
  ]);
  buildZipViaPython(zip2, [
    { name: 'ffmpeg-linux', hex: Buffer.from('ffmpeg').toString('hex'), mode: 0o755 },
  ]);
  const b1 = fs.readFileSync(zip1);
  const b2 = fs.readFileSync(zip2);

  const srv = await startHttpsServer(certs, (req, res) => {
    const body = req.url.includes('chromium') ? b1 : b2;
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(body.length) });
    res.end(body);
  });
  t.after(() => srv.close());

  const fx = createSyntheticFixture(tmp, srv.baseUrl);
  const overrides = {
    allowNonStandardPlanAndPins: true,
    allowLoopbackPorts: true,
    tlsCaPem: certs.caPem,
    cacheRootOverride: fx.cacheRoot,
    homeDirOverride: fx.homeDir,
  };

  await runPreflight({ inputsPath: fx.inputsPath, evidenceDir: fx.evidenceDir }, overrides);
  await runFetchExtract({ inputsPath: fx.inputsPath, evidenceDir: fx.evidenceDir }, overrides);

  // Simulate an external actor creating target 2 destination right after target 1 promotes
  await assert.rejects(
    runVerifyPromote(
      { inputsPath: fx.inputsPath, evidenceDir: fx.evidenceDir },
      {
        ...overrides,
        onAfterTargetPromoted: (dist) => {
          if (dist.targetId === '1.49.1:chromium:1148') {
            fs.mkdirSync(path.join(fx.cacheRoot, 'ffmpeg-1010'));
          }
        },
      }
    ),
    (e) => e.code === 'PARTIAL_PROMOTION_NOT_READY'
  );

  const verdict = JSON.parse(fs.readFileSync(path.join(fx.evidenceDir, 'verdict.json'), 'utf8'));
  assert.equal(verdict.status, 'NOT_READY');
  assert.equal(verdict.hostCacheReady, false);
  assert.equal(verdict.partialPromotion, true);
  assert.equal(verdict.atomicMultiDirectorySuccess, false);
  assert.deepEqual(verdict.promotedPaths, [path.join(fx.cacheRoot, 'chromium-1148')]);
  // Target 1 MUST remain in place (no destructive rollback)
  assert.equal(fs.existsSync(path.join(fx.cacheRoot, 'chromium-1148', 'chrome-linux', 'chrome')), true);
});

test('Repair regressions (F-01..F-04): watchdog non-double-count, unmanifested staged file, strict pythonClosure/dryRun pins, and umask 0077 dirs', async (t) => {
  const tmp = mkTempDir('prereq-repairs-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // F-04: implicit nested directories under restrictive umask 0077 must be chmod 0755
  const umaskZip = path.join(tmp, 'implicit-dirs.zip');
  buildZipViaPython(umaskZip, [
    { name: 'chrome-linux/chrome', hex: Buffer.from('elf').toString('hex'), mode: 0o755 },
    { name: 'chrome-linux/sub/nested/data.pak', hex: Buffer.from('pak').toString('hex'), mode: 0o644 },
  ]);
  const umaskFx = createSyntheticFixture(path.join(tmp, 'umask-fx'), 'https://127.0.0.1');
  const umaskLedger = path.join(tmp, 'umask-ledger.json');
  const umaskDest = path.join(tmp, 'umask-dest');
  const umaskManifest = path.join(tmp, 'umask-manifest.json');
  const pyUmaskRes = childProcess.spawnSync(
    '/bin/sh',
    [
      '-c',
      'umask 077 && exec /usr/bin/python3 -I -S "$1" --archive "$2" --dest "$3" --ledger "$4" --inputs "$5" --target "$6" --manifest "$7"',
      'sh',
      EXTRACT_BOUNDED_PY,
      umaskZip,
      umaskDest,
      umaskLedger,
      umaskFx.inputsPath,
      '1.49.1:chromium:1148',
      umaskManifest,
    ],
    { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' }
  );
  assert.equal(pyUmaskRes.status, 0, pyUmaskRes.stderr);
  assert.equal(fs.lstatSync(umaskDest).mode & 0o777, 0o755);
  assert.equal(fs.lstatSync(path.join(umaskDest, 'chrome-linux')).mode & 0o777, 0o755);
  assert.equal(fs.lstatSync(path.join(umaskDest, 'chrome-linux', 'sub')).mode & 0o777, 0o755);
  assert.equal(fs.lstatSync(path.join(umaskDest, 'chrome-linux', 'sub', 'nested')).mode & 0o777, 0o755);

  // F-03: strict closure & expectedDryRunSha256 validation
  const badClosure1 = path.join(tmp, 'missing-pyclosure.json');
  const i1 = JSON.parse(fs.readFileSync(umaskFx.inputsPath, 'utf8'));
  delete i1.runtime.pythonClosure;
  fs.writeFileSync(badClosure1, JSON.stringify(i1));
  assert.throws(
    () => validateDispatchInputs(badClosure1, { allowNonStandardPlanAndPins: true, allowLoopbackPorts: true, cacheRootOverride: umaskFx.cacheRoot }),
    (e) => e.code === 'MISSING_PYTHON_CLOSURE'
  );

  const badClosure2 = path.join(tmp, 'empty-pyclosure.json');
  const i2 = JSON.parse(fs.readFileSync(umaskFx.inputsPath, 'utf8'));
  i2.runtime.pythonClosure = {};
  fs.writeFileSync(badClosure2, JSON.stringify(i2));
  assert.throws(
    () => validateDispatchInputs(badClosure2, { allowNonStandardPlanAndPins: true, allowLoopbackPorts: true, cacheRootOverride: umaskFx.cacheRoot }),
    (e) => e.code === 'EMPTY_PYTHON_CLOSURE'
  );

  const badClosureArr = path.join(tmp, 'empty-arr-pyclosure.json');
  const i2b = JSON.parse(fs.readFileSync(umaskFx.inputsPath, 'utf8'));
  i2b.runtime.pythonClosure = [];
  fs.writeFileSync(badClosureArr, JSON.stringify(i2b));
  assert.throws(
    () => validateDispatchInputs(badClosureArr, { allowNonStandardPlanAndPins: true, allowLoopbackPorts: true, cacheRootOverride: umaskFx.cacheRoot }),
    (e) => e.code === 'EMPTY_PYTHON_CLOSURE'
  );

  const badClosure3 = path.join(tmp, 'drift-pyclosure.json');
  const i3 = JSON.parse(fs.readFileSync(umaskFx.inputsPath, 'utf8'));
  i3.runtime.pythonClosure['/usr/lib/python3.14/os.py'] = 'f'.repeat(64);
  fs.writeFileSync(badClosure3, JSON.stringify(i3));
  assert.throws(
    () => validateDispatchInputs(badClosure3, { allowNonStandardPlanAndPins: true, allowLoopbackPorts: true, cacheRootOverride: umaskFx.cacheRoot }),
    (e) => e.code === 'PIN_DRIFT'
  );

  const badDryRunPin = path.join(tmp, 'missing-dryrun-pin.json');
  const i4 = JSON.parse(fs.readFileSync(umaskFx.inputsPath, 'utf8'));
  delete i4.playwrightSets[0].expectedDryRunSha256;
  fs.writeFileSync(badDryRunPin, JSON.stringify(i4));
  assert.throws(
    () => validateDispatchInputs(badDryRunPin, { allowNonStandardPlanAndPins: true, allowLoopbackPorts: true, cacheRootOverride: umaskFx.cacheRoot }),
    (e) => e.code === 'MISSING_EXPECTED_DRY_RUN_SHA256'
  );

  const driftDryRunFx = createSyntheticFixture(path.join(tmp, 'drift-dryrun-fx'), 'https://127.0.0.1');
  const i5 = JSON.parse(fs.readFileSync(driftDryRunFx.inputsPath, 'utf8'));
  i5.playwrightSets[0].expectedDryRunSha256 = 'a'.repeat(64);
  fs.writeFileSync(driftDryRunFx.inputsPath, JSON.stringify(i5));
  await assert.rejects(
    runPreflight(
      { inputsPath: driftDryRunFx.inputsPath, evidenceDir: driftDryRunFx.evidenceDir },
      { allowNonStandardPlanAndPins: true, allowLoopbackPorts: true, cacheRootOverride: driftDryRunFx.cacheRoot, homeDirOverride: driftDryRunFx.homeDir }
    ),
    (e) => e.code === 'CLI_DRY_RUN_DRIFT'
  );

  // F-01 & F-02: Multi-target fetch-extract with tight outer watchdog (0.9s) and 350ms target1 delay must NOT double-count,
  // and extra unmanifested file in staged dir must fail runVerifyPromote with UNMANIFESTED_STAGED_FILE.
  const certs = generateLocalTlsCerts(tmp);
  const zip1 = path.join(tmp, 'c1.zip');
  const zip2 = path.join(tmp, 'f2.zip');
  buildZipViaPython(zip1, [
    { name: 'chrome-linux/chrome', hex: Buffer.from('chrome').toString('hex'), mode: 0o755 },
  ]);
  buildZipViaPython(zip2, [
    { name: 'ffmpeg-linux', hex: Buffer.from('ffmpeg').toString('hex'), mode: 0o755 },
  ]);
  const b1 = fs.readFileSync(zip1);
  const b2 = fs.readFileSync(zip2);

  const srv = await startHttpsServer(certs, (req, res) => {
    if (req.url.includes('chromium')) {
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(b1.length) });
        res.end(b1);
      }, 350);
    } else {
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(b2.length) });
      res.end(b2);
    }
  });
  t.after(() => srv.close());

  const fx = createSyntheticFixture(path.join(tmp, 'watchdog-fx'), srv.baseUrl, {
    budget: { total_active_seconds: 1.5 },
  });
  const overrides = {
    allowNonStandardPlanAndPins: true,
    allowLoopbackPorts: true,
    tlsCaPem: certs.caPem,
    cacheRootOverride: fx.cacheRoot,
    homeDirOverride: fx.homeDir,
  };
  await runPreflight({ inputsPath: fx.inputsPath, evidenceDir: fx.evidenceDir }, overrides);
  // Pre-seed ledger activeSecondsTotal to 0.7s so remaining budget is 0.8s;
  // Target 1 takes ~0.4s -> under the old double-counting bug (0.7 + 0.4 + 0.4 = 1.5+) Target 2 would fail,
  // whereas non-double-counted elapsed (~0.7 + 0.5 = 1.2 <= 1.5) succeeds!
  const ledgerPath = path.join(fx.evidenceDir, 'counters.json');
  const preLedger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  preLedger.activeSecondsTotal = 0.7;
  fs.writeFileSync(ledgerPath, JSON.stringify(preLedger, null, 2));

  const fetchRes = await runFetchExtract({ inputsPath: fx.inputsPath, evidenceDir: fx.evidenceDir }, overrides);
  assert.equal(fetchRes.ok, true);

  // F-02: Drop an unmanifested file into staged dir before runVerifyPromote
  const rogueFile = path.join(fx.stagingDir, 'extracted', 'ffmpeg-1010', 'rogue-extra.txt');
  fs.writeFileSync(rogueFile, 'unexpected', { mode: 0o644 });
  await assert.rejects(
    runVerifyPromote({ inputsPath: fx.inputsPath, evidenceDir: fx.evidenceDir }, overrides),
    (e) => e.code === 'UNMANIFESTED_STAGED_FILE'
  );
  assert.equal(fs.existsSync(path.join(fx.cacheRoot, 'chromium-1148')), false);
  assert.equal(fs.existsSync(path.join(fx.cacheRoot, 'ffmpeg-1010')), false);
});
