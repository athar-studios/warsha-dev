// Read-only checker for the frozen asset provenance manifest (v2). A3 gate.
// Fails closed on any missing/extra/mismatched input. Builtin-only imports.
import { readFile } from 'node:fs/promises';
import { verifyManifest } from './asset-contract.mjs';

try {
  if (process.argv.length !== 3) throw new Error('usage: node verify-assets.mjs MANIFEST');
  const manifestArg = process.argv[2];
  const bytes = await readFile(manifestArg);
  const manifest = JSON.parse(bytes.toString('utf8'));
  const result = await verifyManifest(manifest);
  console.log(JSON.stringify({ ok: true, ...result, timestamp: new Date().toISOString(), evidenceKind: 'static-frontend-only' }));
} catch (error) {
  console.error(error?.message ?? String(error));
  process.exitCode = 1;
}
