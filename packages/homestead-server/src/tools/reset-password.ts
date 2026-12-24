/**
 * `bun tools/reset-password.ts --data-dir <dir> [--email <email>]`
 *
 * Rotates a household superuser's password via `myhomestead/homestead`.
 */

import { resolve } from 'node:path';
import { connectMyHomestead } from '../backend/process';
import { resetSuperuserPassword } from '../bootstrap';
import { flagValue } from './flags';

const argv = process.argv.slice(2);
const dataDir = flagValue(argv, '--data-dir');
if (!dataDir) {
  console.error('usage: reset-password.ts --data-dir <dir> [--email <email>]');
  process.exit(1);
}

const backend = await connectMyHomestead({ dataDir: resolve(dataDir) });
try {
  const { email, password } = await resetSuperuserPassword(backend, flagValue(argv, '--email'));
  console.log('superuser password reset:');
  console.log(`  Email:    ${email}`);
  console.log(`  Password: ${password}`);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
} finally {
  await backend.close();
}
