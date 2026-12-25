/**
 * Locate and delegate native backend commands to the `myhomestead/homestead`
 * binary.
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface FindMyHomesteadOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  selfBin?: string;
}

/**
 * Find the `myhomestead/homestead` Rust binary, or return `null` if not found.
 * Checks:
 *  1. `MYHOMESTEAD_BIN` / `HOMESTEAD_BACKEND_BIN`
 *  2. `myhomestead` or `homestead` on `PATH` (skipping `node_modules/.bin` and
 *     the currently executing launcher binary so we never recurse).
 */
export function findMyHomesteadBinary(opts: FindMyHomesteadOptions = {}): string | null {
  const env = opts.env ?? process.env;
  const fromEnv = env.MYHOMESTEAD_BIN || env.HOMESTEAD_BACKEND_BIN;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;

  const selfBin = opts.selfBin ? resolve(opts.selfBin) : resolve(process.execPath);
  const pathDirs = (env.PATH ?? '').split(':').filter(Boolean);
  for (const name of ['myhomestead', 'homestead']) {
    for (const dir of pathDirs) {
      if (dir.includes('node_modules/.bin')) continue;
      const full = resolve(join(dir, name));
      if (full === selfBin) continue;
      if (existsSync(full)) return full;
    }
  }
  return null;
}

/**
 * Forward a command (such as `backup [now|list|verify]`) directly to the
 * `myhomestead/homestead` binary, inheriting stdio and returning its exit code.
 */
export function delegateToMyHomestead(
  subcommand: string,
  args: string[],
  opts: FindMyHomesteadOptions = {},
): number {
  const bin = findMyHomesteadBinary(opts);
  if (!bin) {
    console.error(
      `Could not find the myhomestead/homestead binary on PATH or via MYHOMESTEAD_BIN.\n` +
        `Install myhomestead/homestead or set MYHOMESTEAD_BIN to run \`homestead ${subcommand}\`.`,
    );
    return 1;
  }
  const result = spawnSync(bin, [subcommand, ...args], {
    stdio: 'inherit',
    env: opts.env ?? process.env,
    cwd: opts.cwd ?? process.cwd(),
  });
  if (result.error) {
    console.error(`failed to execute ${bin}: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}
