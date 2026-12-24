/**
 * `bun tools/stored-credentials.ts --data-dir <dir> --ids a,b`
 *
 * Reports which of the given credential IDs have a stored value in `myhomestead`.
 */

import { resolve } from 'node:path';
import { connectMyHomestead } from '../backend/process';
import { flagValue } from './flags';

const args = process.argv.slice(2);
const dataDir = flagValue(args, '--data-dir') ?? flagValue(args, '--db');
const ids = (flagValue(args, '--ids') ?? '').split(',').filter((id) => /^[a-z0-9-]+$/.test(id));
const out = (stored: string[]) => process.stdout.write(`${JSON.stringify({ stored })}\n`);

if (!dataDir || ids.length === 0) {
  out([]);
  process.exit(0);
}

const backend = await connectMyHomestead({ dataDir: resolve(dataDir) });
try {
  const stored: string[] = [];
  for (const id of ids) {
    const res = await backend.rawFetch(`/v1/credentials/${encodeURIComponent(id)}`);
    if (!res.ok) continue;
    const rec = (await res.json()) as { value?: unknown };
    if (typeof rec.value === 'string' && rec.value !== '') stored.push(id);
  }
  out(stored);
} catch {
  out([]);
} finally {
  await backend.close();
}
