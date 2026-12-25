import { describe, expect, test } from 'vitest';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { delegateToMyHomestead, findMyHomesteadBinary } from './myhomestead.ts';

describe('myhomestead binary discovery and delegation', () => {
  test('prefers MYHOMESTEAD_BIN when it exists', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-cli-test-'));
    try {
      const bin = join(dir, 'homestead');
      writeFileSync(bin, '#!/bin/sh\necho ok\n');
      chmodSync(bin, 0o755);
      expect(findMyHomesteadBinary({ env: { MYHOMESTEAD_BIN: bin, PATH: '' } })).toBe(bin);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('skips node_modules/.bin and selfBin on PATH', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-cli-path-'));
    try {
      const fakeBin = join(dir, 'homestead');
      writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n');
      chmodSync(fakeBin, 0o755);
      expect(
        findMyHomesteadBinary({
          env: { PATH: dir },
          selfBin: fakeBin,
        }),
      ).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('delegates subcommand and args to the resolved binary', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-cli-del-'));
    try {
      const fakeBin = join(dir, 'homestead');
      writeFileSync(fakeBin, '#!/bin/sh\n[ "$1" = "backup" ] && [ "$2" = "list" ]\n');
      chmodSync(fakeBin, 0o755);
      const code = delegateToMyHomestead('backup', ['list'], {
        env: { MYHOMESTEAD_BIN: fakeBin },
      });
      expect(code).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
