#!/usr/bin/env node
// scripts/build-expert-catalog.mjs — build data/experts/ from the agency-agents persona tree.
//
// Usage:
//   node scripts/build-expert-catalog.mjs <path-to>/assets/agency-agents   regenerate the data files
//   node scripts/build-expert-catalog.mjs --check                           verify the committed files
//
// Output (deterministic: ids sorted, no timestamps):
//   data/experts/index.json          small index, one record per expert (no persona body)
//   data/experts/personas.ndjson.gz  one JSON line per expert {"id","persona"}, gzip level 9
// The licence and attribution files are committed by hand next to them and are checked, not generated.
// `names_ar.json` (curated Arabic display names, one per expert id) is likewise hand-maintained: `--check`
// requires an Arabic name for every expert and rejects names for unknown ids, `write` never touches it.
//
// Dependency-free on purpose (node:fs, node:zlib, node:crypto) so it runs before `pnpm install`.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'data', 'experts');

// The category folder name is the id prefix. The routing key maps a category to the Warsha role whose
// model route the expert borrows; anything unlisted routes through the PM role.
const ROUTING = {
  engineering: 'coder',
  'game-development': 'coder',
  gis: 'coder',
  'spatial-computing': 'coder',
  design: 'designer',
  security: 'security',
  testing: 'qa',
  marketing: 'marketer',
  'paid-media': 'marketer',
  sales: 'marketer',
  research: 'researcher',
  academic: 'researcher',
  product: 'pm',
  'project-management': 'pm',
  hr: 'pm',
  company: 'pm',
  finance: 'pm',
  legal: 'pm',
  healthcare: 'researcher',
  support: 'feedback',
  'supply-chain': 'pm',
  specialized: 'pm',
};

// Tools policy: only categories that write code may write to the workspace; everything else reads.
const WRITES = new Set(['engineering', 'game-development', 'gis', 'spatial-computing']);

function frontmatter(text, file) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`${file}: no frontmatter`);
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    let value = kv[2].trim();
    if (/^".*"$/.test(value) || /^'.*'$/.test(value)) value = value.slice(1, -1);
    meta[kv[1]] = value;
  }
  return { meta, body: m[2].trim() };
}

// A persona without an English description falls back to its first prose paragraph, never to Chinese.
function firstParagraph(body) {
  const para = body.split(/\r?\n\r?\n/).map((p) => p.trim()).find((p) => p !== '' && !p.startsWith('#'));
  const text = (para ?? '').replace(/\s+/g, ' ');
  return text.length > 240 ? `${text.slice(0, 237)}...` : text;
}

function build(srcDir) {
  const experts = [];
  const personas = [];
  for (const category of fs.readdirSync(srcDir).sort()) {
    const dir = path.join(srcDir, category);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort()) {
      const slug = file.slice(0, -3);
      const { meta, body } = frontmatter(fs.readFileSync(path.join(dir, file), 'utf8'), `${category}/${file}`);
      if (!meta.name) throw new Error(`${category}/${file}: no name`);
      const id = `${category}/${slug}`;
      experts.push({
        id,
        name: meta.name,
        category,
        icon: meta.emoji ?? '',
        description: meta.descriptionEn ?? firstParagraph(body),
        description_zh: meta.description ?? '',
        routing_key: slug === 'engineering-devops-automator' ? 'release' : (ROUTING[category] ?? 'pm'),
        tools_policy: WRITES.has(category) ? 'workspace_write' : 'read_only',
        source: 'builtin',
      });
      personas.push(JSON.stringify({ id, persona: body }));
    }
  }
  return { experts, ndjson: `${personas.join('\n')}\n` };
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function write(srcDir) {
  const { experts, ndjson } = build(srcDir);
  const categories = [...new Set(experts.map((e) => e.category))].sort();
  const index = { schema: 1, count: experts.length, categories, experts };
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(index, null, 1)}\n`);
  // mtime 0 + no filename keeps the gzip bytes identical across runs.
  fs.writeFileSync(path.join(OUT, 'personas.ndjson.gz'), zlib.gzipSync(Buffer.from(ndjson), { level: 9 }));
  console.log(`expert catalog: ${experts.length} experts, ${categories.length} categories`);
}

function check() {
  const problems = [];
  const need = ['index.json', 'names_ar.json', 'personas.ndjson.gz', 'LICENSE-agency-agents', 'ATTRIBUTION.md'];
  for (const f of need) if (!fs.existsSync(path.join(OUT, f))) problems.push(`missing data/experts/${f}`);
  if (problems.length === 0) {
    const index = JSON.parse(fs.readFileSync(path.join(OUT, 'index.json'), 'utf8'));
    const lines = zlib
      .gunzipSync(fs.readFileSync(path.join(OUT, 'personas.ndjson.gz')))
      .toString()
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    if (index.experts.length !== lines.length) problems.push('index and personas differ in length');
    const ids = new Set(index.experts.map((e) => e.id));
    const namesAr = JSON.parse(fs.readFileSync(path.join(OUT, 'names_ar.json'), 'utf8')).names ?? {};
    for (const id of ids) if (!/[\u0600-\u06FF]/.test(namesAr[id] ?? '')) problems.push(`no Arabic name for ${id}`);
    for (const id of Object.keys(namesAr)) if (!ids.has(id)) problems.push(`Arabic name for unknown expert ${id}`);
    if (ids.size !== index.experts.length) problems.push('duplicate expert id');
    if (!ids.has('hr/hr-recruiter')) problems.push('mandatory HR expert hr/hr-recruiter is missing');
    for (const l of lines) if (!ids.has(l.id) || !l.persona) problems.push(`persona without index entry: ${l.id}`);
  }
  if (problems.length > 0) {
    for (const p of problems) console.log(`expert-catalog: ${p}`);
    process.exit(1);
  }
  console.log(`expert-catalog: ok (index sha256 ${sha(fs.readFileSync(path.join(OUT, 'index.json'))).slice(0, 12)})`);
}

const arg = process.argv[2];
if (arg === '--check') check();
else if (arg) write(path.resolve(arg));
else {
  console.error('usage: build-expert-catalog.mjs <agency-agents dir> | --check');
  process.exit(2);
}
