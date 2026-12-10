// Read-only checker. Acceptance is executed by a separate verifier.
import { readFile } from 'node:fs/promises';
import { sha, verifyManifest } from './asset-contract.mjs';

try {
  if (process.argv.length !== 3) throw new Error('usage: node verify-assets.mjs MANIFEST');
  const bytes = await readFile(process.argv[2]);
  const result = await verifyManifest(JSON.parse(bytes));
  console.log(JSON.stringify({ ok: true, ...result, manifestSha256: sha(bytes), timestamp: new Date().toISOString(), evidenceKind: 'static-frontend-only' }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
