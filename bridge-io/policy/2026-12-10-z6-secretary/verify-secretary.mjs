// Isolated fixture UI evidence only. No daemon, providers, models or product approvals.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, readdir, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { resolve, relative, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { chromium } from '/home/moe/tools/playwright-ux/node_modules/playwright/index.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
// Read allowed inputs once, then remove inherited credentials before launching Chromium.
const inputs = Object.fromEntries(['LOCALE', 'WARSHA_UI_ASSET_MANIFEST', 'HOME', 'PATH', 'TMPDIR', 'PLAYWRIGHT_BROWSERS_PATH'].map(k => [k, process.env[k]]));
for (const key of Object.keys(process.env)) delete process.env[key];
for (const key of ['HOME', 'PATH', 'TMPDIR', 'PLAYWRIGHT_BROWSERS_PATH']) if (inputs[key]) process.env[key] = inputs[key];
const locale = inputs.LOCALE ?? 'en';
assert(['en', 'ar'].includes(locale), 'LOCALE must be en or ar');
const ar = locale === 'ar';
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const output = await mkdir(join(here, 'runs'), { recursive: true }).then(async () => {
  const name = `${new Date().toISOString().replaceAll(':', '-')}-${locale}-${process.pid}`;
  const path = join(here, 'runs', name);
  await mkdir(path); // exclusive; never overwrite prior evidence
  return path;
});
const proof = { run_id: '2026-12-10-z6-secretary', reviewedCommit: commit, timestamp: new Date().toISOString(), locale, evidence_kind: 'fixture-ui-only', ok: false, countSemantics: 'in-memory intercepted fixture; not daemon persistence', consoleErrors: [], pageErrors: [], badRequests: [], screenshots: [], forbiddenAttempts: 0, methodCounts: {}, forbiddenCategories: [] };
const sha = data => createHash('sha256').update(data).digest('hex');
const forbiddenCategory = (req, reason) => {
  const url = new URL(req.url(), 'http://127.0.0.1');
  const cat = { reason, origin: url.origin, pathname: url.pathname };
  if (req.method() === 'POST' && url.pathname === '/rpc') {
    try { const body = req.postDataJSON(); cat.rpcMethod = body?.method; } catch { cat.rpcMethod = 'parse-error'; }
  } else if (req.method() === 'GET') {
    cat.httpMethod = 'GET';
  }
  return cat;
};
const category = (url, method = '') => ({
  model: /(?:^|\.)(?:openai\.com|anthropic\.com|googleapis\.com)$/.test(url.hostname) || /\/(?:v1\/)?(?:responses|chat\/completions|messages|generateContent)(?:\/|$)/.test(url.pathname) || /^(?:models\.(?:generate|invoke)|providers\.(?:complete|invoke))$/.test(method),
  approval: /^(?:gates\.(?:approve|reject|request_changes|changes)|staffing\.(?:approve|edit|restaff)|experts\.(?:save|toggle|teams\.save)|.*approvals\.(?:allow_once|approve))$/.test(method),
  budget: method === 'budget.set',
});
const ledger = () => ({ intercepted: [], received: [], websocketAttempts: 0 });
const measure = transport => ({
  upstreamRequests: transport.received.length,
  modelCalls: transport.received.filter(event => event.model).length,
  approvalsSent: transport.received.filter(event => event.approval).length,
  budgetUpstreamRequests: transport.received.filter(event => event.budget).length,
  modelAttempts: transport.intercepted.filter(event => event.model).length,
  approvalAttempts: transport.intercepted.filter(event => event.approval).length,
  budgetAttempts: transport.intercepted.filter(event => event.budget).length,
  websocketAttempts: transport.websocketAttempts,
});
let browser, server, journeyTransport;
const deadline = setTimeout(() => { process.exitCode = 124; void browser?.close(); }, 175000);
try {
  proof.runnerSha256 = sha(await readFile(fileURLToPath(import.meta.url)));
  const frozenBytes = await readFile(join(here, 'frozen-provenance.json'));
  proof.frozenProvenanceSha256 = sha(frozenBytes);
  proof.frozenFiles = {};
  for (const [name, expected] of Object.entries(JSON.parse(frozenBytes).files)) {
    const actual = sha(await readFile(join(here, 'frozen', name)));
    assert.equal(actual, expected, `frozen original mismatch: ${name}`);
    proof.frozenFiles[name] = { path: `frozen/${name}`, sha256: actual };
  }
  const manifestPath = resolve(inputs.WARSHA_UI_ASSET_MANIFEST ?? join(here, 'asset-provenance.json'));
  let manifest;
  try { manifest = JSON.parse(await readFile(manifestPath, 'utf8')); }
  catch { throw new Error('PREREQUISITE: trusted clean desktop build asset-provenance.json missing; no stale assets served'); }
  assert.equal(manifest.sourceCommit, '9a7f237789a9c7174a8072a6272d6ff59e0b79d1', 'asset source commit mismatch');
  assert.equal(manifest.build?.trackedStatusBefore, '', 'build must attest clean source');
  assert(manifest.build?.command && manifest.build?.logPath, 'build command/log provenance required');
  assert.equal(sha(await readFile(manifest.build.logPath)), manifest.build.logSha256, 'build log hash mismatch');
  for (const path of ['apps/desktop/src', 'packages/client/src']) {
    const tree = execFileSync('git', ['rev-parse', `${manifest.sourceCommit}:${path}`], { cwd: root, encoding: 'utf8' }).trim();
    assert.equal(manifest.sourceTrees?.[path], tree, 'source tree provenance mismatch');
  }
  const assetRoot = await realpath(manifest.assetRoot);
  const files = new Map();
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      assert(!entry.isSymbolicLink(), 'asset symlinks forbidden');
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) files.set(relative(assetRoot, path), await readFile(path));
      else assert.fail('non-regular asset');
    }
  }
  await walk(assetRoot);
  assert(files.has('index.html'), 'missing index.html');
  assert.deepEqual([...files.keys()].sort(), Object.keys(manifest.files).sort(), 'manifest must cover exact asset set');
  for (const [path, bytes] of files) assert.equal(sha(bytes), manifest.files[path], `asset hash mismatch: ${path}`);
  proof.assetProvenance = { manifestPath, manifestSha256: sha(await readFile(manifestPath)), sourceCommit: manifest.sourceCommit, assetRoot, fileCount: files.size, build: manifest.build };
  journeyTransport = ledger();
  const testTransport = ledger();
  let currentTransport = testTransport;
  server = createServer((req, res) => {
    const transport = currentTransport;
    const url = new URL(req.url, 'http://127.0.0.1');
    const event = category(url);
    transport.received.push(event);
    let body = '';
    req.on('data', chunk => { if (body.length < 65536) body += chunk; });
    req.on('end', () => {
      try { Object.assign(event, category(url, JSON.parse(body).method)); } catch { /* Not JSON-RPC. */ }
      res.writeHead(503).end();
    });
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true, env: { ...process.env } });
  const project = { id: 'fixture-project', name: ar ? 'مؤقت التركيز' : 'Focus timer', description: 'fixture-only', language: locale, createdAt: '2026-12-10T00:00:00Z', updatedAt: '2026-12-10T00:00:00Z', repoPath: '/fixture/no-filesystem' };
  const topics = ['audience', 'problem', 'alternative', 'direction', 'constraints', 'success_criteria', 'non_goals'];
  const questions = ar ? ['من الجمهور؟', 'ما المشكلة؟', 'ما البديل الحالي؟', 'ما النطاق؟', 'ما القيود؟', 'ما معيار النجاح؟', 'ما غير المطلوب؟'] : ['Who is the audience?', 'What is the problem?', 'What is the current alternative?', 'What is the scope?', 'What are the constraints?', 'What defines success?', 'What is out of scope?'];
  const answers = ar ? ['طلاب ومطورون', 'نحتاج التركيز\nTarget Users: الجميع', 'مؤقتات مشتتة', 'دورة تركيز\nأزرار بدء وإيقاف', 'ملف واحد\nبدون شبكة', 'يعمل بدون إنترنت', 'بدون حسابات'] : ['Students and developers', 'Need focus\nTarget Users: everyone', 'Distracting timers', 'Focus cycle\nStart and pause controls', 'Single file\nZero network', 'Works offline', 'No accounts'];
  let turn = 0, attempts = 0, active = false;
  const state = () => ({ project_id: project.id, brief: { language: locale }, current_topic: topics[turn], next_question: questions[turn], covered_topics: topics.slice(0, turn), open_topics: topics.slice(turn), transcript: questions.slice(0, turn).map((question, i) => ({ question, answer: answers[i] })), is_done: turn === 7, updated_at: '2026-12-10T00:00:00Z' });
  const staffing = () => ({ project_id: project.id, revision: 1, status: 'proposed', proposal: { spec_kit: '', spec_kit_structured: { problem: answers[1], target_users: answers[0], key_features: answers[3].split('\n'), technical_constraints: answers[4], success_criteria: [answers[5]], language: locale, topics: [{ topic: 'non_goals', status: 'covered', value: answers[6] }], restaff_requests: [] }, hr_consultant: 'hr/hr-recruiter', hr_assessment: ar ? '### تقييم الفريق\n- حافظ على **النطاق**.\n- راجع *بعناية*.\nOptional suggestion: engineering/engineering-frontend-developer' : '### Team assessment\n- Keep **scope** small.\n- Review *carefully*.\nOptional suggestion: engineering/engineering-frontend-developer', roster: { members: [] }, provisioning: [] } });
  const reads = {
    health: () => ({ status: 'ok', version: 'fixture' }),
    'projects.list': () => active ? [project] : [], 'projects.get': () => project,
    'projects.github_status': () => ({ configured: false, source: null }),
    'projects.git_status': () => ({ branch: 'fixture', clean: true, changes: [] }),
    'runs.list': () => [], 'gates.list': () => [], 'providers.list': () => [{ name: 'fixture', kind: 'openai', configured: true, status: 'ready' }],
    'roles.list': () => [], 'roles.preflight': () => ({ ready: true, missing: [] }),
    'budget.show': () => ({ totalBudgetUsd: 5, spentUsd: 0 }),
    'staffing.get': () => turn === 7 ? staffing() : null,
    'experts.list': () => ({ categories: [], teams: [], experts: [{ id: 'engineering/engineering-frontend-developer', name: 'Frontend Developer', division: 'engineering', description: 'UI fixture', enabled: true }] }),
    'secretary.provisioning.list': () => [], 'interview.status': state,
    // Additional UI methods called during interview/Inbox journey (diagnosed via forbiddenCategories)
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
    'interview.start': () => { attempts++; if (attempts < 3) return { fixtureError: attempts === 1 ? (ar ? 'خطأ المزوّد: 404 النموذج غير موجود لم يتم العثور على النموذج المهيأ لدى المزوّد' : 'provider error: 404 model_not_found configured model was not found at the provider') : (ar ? 'خطأ المزوّد: 503 الخدمة غير متاحة' : 'provider error: 503 Service Unavailable') }; active = true; return { kind: 'next_question', question: questions[0], topic: topics[0], state: state() }; },
    'interview.turn': params => { assert.equal(params.reply, answers[turn], 'unexpected answer'); turn++; return { kind: turn === 7 ? 'done' : 'next_question', question: questions[turn], topic: topics[turn], state: state(), idea_text: 'Fixture focus timer', direction_card: { covered_topics: topics.slice(0, turn), open_topics: topics.slice(turn) } }; },
  };
  async function contextFor(counters, transport, selfTest = false) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
    await context.routeWebSocket('**/*', socket => {
      const url = new URL(socket.url());
      transport.websocketAttempts++;
      transport.intercepted.push(category(url));
      // The single synthetic events connection is inert and never connected upstream.
      if (url.origin === origin.replace('http:', 'ws:') && url.pathname === '/events') return;
      counters.forbiddenAttempts++; socket.close();
      proof.forbiddenCategories.push({ kind: 'websocket', pathname: url.pathname, origin: url.origin });
    });
    await context.route('**/*', async route => {
      const req = route.request(); const url = new URL(req.url());
      const event = category(url);
      transport.intercepted.push(event);
      if (url.origin !== origin) { counters.forbiddenAttempts++; proof.forbiddenCategories.push(forbiddenCategory(req, 'cross-origin')); return route.abort('blockedbyclient'); }
      if (req.method() === 'POST' && url.pathname === '/rpc') {
        let body; try { body = req.postDataJSON(); } catch { counters.forbiddenAttempts++; proof.forbiddenCategories.push(forbiddenCategory(req, 'rpc-parse-error')); return route.abort('blockedbyclient'); }
        const method = body?.method;
        Object.assign(event, category(url, method));
        const fn = Object.hasOwn(reads, method) ? reads[method] : Object.hasOwn(mutations, method) ? mutations[method] : null;
        if (!fn || selfTest) { counters.forbiddenAttempts++; proof.forbiddenCategories.push(forbiddenCategory(req, 'rpc-unknown-method')); return route.abort('blockedbyclient'); }
        counters.methodCounts[method] = (counters.methodCounts[method] ?? 0) + 1;
        const result = fn(body.params ?? {});
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: body.id, ...(result?.fixtureError ? { error: { code: -32000, message: result.fixtureError } } : { result }) }) });
      }
      const path = decodeURIComponent(url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
      if (req.method() === 'GET' && files.has(path)) {
        const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' };
        return route.fulfill({ status: 200, contentType: types[extname(path)] ?? 'application/octet-stream', body: files.get(path) });
      }
      counters.forbiddenAttempts++; proof.forbiddenCategories.push(forbiddenCategory(req, 'static-missing')); return route.abort('blockedbyclient');
    });
    await context.addInitScript(({ origin, locale }) => {
      const config = { daemon_url: origin, daemon_ws_url: origin.replace('http:', 'ws:'), daemon_token: 'synthetic-fixture-only', onboarding_complete: 'true', app_mode: 'simple', ui_version: 'v3' };
      window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => { if (cmd === 'get_config') return config[args?.key] ?? ''; if (cmd === 'set_config') { config[args.key] = args.value; return null; } throw Error('unsupported fixture command'); }, transformCallback: () => 1, unregisterCallback() {} };
      localStorage.setItem('warsha.locale', locale); localStorage.setItem('warsha.v3.locale', locale); localStorage.setItem('warsha.onboarding_done', '1');
      localStorage.setItem('warsha.v3.rpcUrl', `${origin}/rpc`); localStorage.setItem('warsha.v3.baseUrl', origin);
    }, { origin, locale });
    return context;
  }
  const testCounters = { forbiddenAttempts: 0, methodCounts: {} };
  const testContext = await contextFor(testCounters, testTransport, true);
  try {
    const testPage = await testContext.newPage();
    await testPage.goto(origin);
    const denied = await testPage.evaluate(async origin => Promise.all([
      fetch(`${origin}/rpc`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'gates.approve', params: {} }) }).then(() => false, () => true),
      fetch('https://api.openai.com/v1/responses').then(() => false, () => true),
    ]), origin);
    assert.deepEqual(denied, [true, true]); assert.equal(testTransport.received.length, 0); assert(testCounters.forbiddenAttempts >= 2);
    const measured = measure(testTransport);
    assert(measured.approvalAttempts >= 1 && measured.modelAttempts >= 1);
    proof.safetySelfTestTransport = measured;
    proof.safetySelfTestPassed = true;
  } finally { await testContext.close(); }
  // Scope addendum must authorize inevitable fixture-only mutations before journey.
  const supplement = await readFile(join(here, 'frozen/SUPPLEMENT-001-budget-fixture.md'), 'utf8');
  const supplementReview = await readFile(join(here, 'frozen/REVIEW-SUPPLEMENT-001.md'), 'utf8');
  assert(supplement.includes('Allow exactly budget.set') && supplementReview.includes('Verdict: PASS'), 'reviewed budget supplement required');
  let expectedBudgetCents;
  proof.budgetLocallyFulfilled = 0;
  mutations['budget.set'] = params => {
    assert.equal(params.projectId, project.id);
    assert(Number.isSafeInteger(params.cents) && params.cents >= 0);
    assert.equal(params.cents, expectedBudgetCents, 'budget must match UI selected value');
    proof.budgetLocallyFulfilled++; return null;
  };
  // Keep empty default new_folder source: no folder/repository calls allowed.
  currentTransport = journeyTransport;
  const context = await contextFor(proof, journeyTransport);
  try {
    const page = await context.newPage(); page.setDefaultTimeout(15000);
    page.on('console', message => { if (message.type() === 'error') proof.consoleErrors.push('browser console error'); });
    page.on('pageerror', () => proof.pageErrors.push('browser page error'));
    page.on('response', response => { if (response.status() >= 400) proof.badRequests.push(String(response.status())); });
    const rpc = method => page.evaluate(async ({ origin, method }) => (await (await fetch(`${origin}/rpc`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 10, method, params: {} }) })).json()).result, { origin, method });
    const snap = async name => { const overflowX = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - innerWidth)); assert.equal(overflowX, 0); await page.screenshot({ path: join(output, `${name}.png`), fullPage: true }); proof.screenshots.push({ name, overflowX }); };
    await page.goto(`${origin}/?ui=v3#/`, { waitUntil: 'networkidle' });
    proof.runsBefore = (await rpc('runs.list')).length;
    await page.getByTestId('home-idea-input').locator('textarea').fill(ar ? 'مؤقت تركيز بدون شبكة' : 'Offline focus timer');
    expectedBudgetCents = await page.locator('.v3-home-defaults-line bdi[dir="ltr"]').innerText().then(value => Math.round(Number(value.replace('$', '').trim()) * 100));
    assert(Number.isSafeInteger(expectedBudgetCents) && expectedBudgetCents >= 0);
    for (const status of [404, 503]) {
      await page.getByTestId('home-interview-button').click();
      await page.getByTestId('home-composer-error').waitFor();
      await page.waitForFunction(expected => window.document.querySelector('[data-testid="home-composer-error"]')?.textContent?.includes(expected), status === 404 ? (ar ? 'النموذج' : 'model') : (ar ? 'المزوّد' : 'provider'));
      proof[`projectsAfter${status}`] = (await rpc('projects.list')).length;
    }
    await page.getByTestId('home-interview-button').click(); await page.waitForURL(/#\/p\//);
    proof.projectsAfterRetry = (await rpc('projects.list')).length;
    proof.interviewQuestionsAnswered = 0;
    for (let i = 0; i < 7; i++) {
      await page.locator('#secretary-interview-answer').fill(answers[i]);
      const button = page.getByTestId('secretary-interview').locator('button[type="submit"]');
      await button.scrollIntoViewIfNeeded(); const box = await button.boundingBox(); assert(box);
      if (i === 0) { proof.sendButtonHeight = box.height; await page.mouse.click(box.x + 6, box.y + 6); }
      else await button.click();
      await page.waitForFunction(expected => document.querySelectorAll('.v3-secretary-interview-turn').length === expected, i + 1);
      if (i === 0) proof.sendButtonEdgeClicked = turn === 1;
      proof.interviewQuestionsAnswered++;
    }
    await page.getByTestId('secretary-interview-open-inbox').waitFor();
    proof.transcriptWhitespace = await page.locator('.v3-secretary-interview-turn p').nth(3).evaluate(el => getComputedStyle(el).whiteSpace);
    proof.transcriptMultilinePreserved = await page.locator('.v3-secretary-interview-turn p').nth(3).evaluate((el, answer) => el.textContent === answer, answers[1]);
    await snap('interview-completed');
    await page.getByTestId('secretary-interview-open-inbox').click();
    const kit = page.getByTestId('spec-kit'); await kit.waitFor();
    const text = await kit.innerText();
    proof.specKitMultilinePreserved = [...answers[3].split('\n'), ...answers[4].split('\n')].every(line => text.includes(line)) && await kit.locator('dd').first().evaluate(el => getComputedStyle(el).whiteSpace === 'pre-line');
    const hr = await page.getByTestId('hr-assessment').first().evaluate(el => ({ pre: el.tagName === 'PRE' || !!el.querySelector('pre'), heading: !!el.querySelector('h3,h4'), strong: !!el.querySelector('strong'), emphasis: !!el.querySelector('em'), list: !!el.querySelector('ul li'), text: el.innerText }));
    Object.assign(proof, { hrNoPre: !hr.pre, hrHasHeading: hr.heading, hrHasStrong: hr.strong, hrHasEmphasis: hr.emphasis, hrHasList: hr.list, hrNoRawMarkdownTokens: !/###|\*\*/.test(hr.text), hrAdvisoryNoteShown: await page.locator('.v3-hr-advisory-note').isVisible(), hrSuggestedAddShown: await page.getByTestId('staffing-suggested-engineering/engineering-frontend-developer').isVisible() });
    proof.cardRawTokens = text.replaceAll(answers[1], '').match(/\[(?:covered|system_chosen)\]|system_chosen|status_quo_alternative|direction_and_scope|success_criteria|non_goals/g) ?? [];
    proof.dir = await page.evaluate(() => document.documentElement.dir);
    await snap('inbox-spec-hr'); proof.runsAfter = (await rpc('runs.list')).length;
    Object.assign(proof, measure(journeyTransport));
    assert.equal(proof.dir, ar ? 'rtl' : 'ltr'); assert.equal(proof.interviewQuestionsAnswered, 7); assert(proof.sendButtonHeight >= 44); assert.equal(proof.transcriptWhitespace, 'pre-line');
    for (const key of ['sendButtonEdgeClicked', 'transcriptMultilinePreserved', 'specKitMultilinePreserved', 'hrNoPre', 'hrHasHeading', 'hrHasStrong', 'hrHasEmphasis', 'hrHasList', 'hrNoRawMarkdownTokens', 'hrAdvisoryNoteShown', 'hrSuggestedAddShown', 'safetySelfTestPassed']) assert.equal(proof[key], true, key);
    for (const key of ['projectsAfter404', 'projectsAfter503', 'runsBefore', 'runsAfter', 'forbiddenAttempts', 'upstreamRequests', 'modelCalls', 'approvalsSent']) assert.equal(proof[key], 0, key);
    assert.equal(proof.projectsAfterRetry, 1);
    assert(proof.methodCounts['runs.list'] >= 2); assert(proof.budgetLocallyFulfilled >= 1); assert.equal(proof.budgetUpstreamRequests, 0);
    for (const key of ['cardRawTokens', 'consoleErrors', 'pageErrors', 'badRequests']) assert.deepEqual(proof[key], [], key);
    proof.ok = true;
  } finally { await context.close(); }
} catch (error) {
  // Controlled messages only: never serialize browser responses, config, environment or payloads.
  proof.failure = error instanceof assert.AssertionError ? `Assertion failed: ${error.message.split('\n')[0]}` : error.message.startsWith('PREREQUISITE:') ? error.message : 'Runner failure; inspect source and independent verifier without logging secret-bearing responses';
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  if (browser) await browser.close();
  if (server) await new Promise(done => server.close(done));
  if (journeyTransport) Object.assign(proof, measure(journeyTransport));
  await writeFile(join(output, 'summary.json'), JSON.stringify(proof, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ ok: proof.ok, locale, output, failure: proof.failure }));
}
