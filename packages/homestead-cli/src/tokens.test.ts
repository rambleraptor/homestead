import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveProfile } from './credentials.ts';
import {
  createTokenCmd,
  formatScope,
  listTokensCmd,
  parseExpires,
  parseScopeSpec,
  revokeTokenCmd,
} from './tokens.ts';

let configDir: string;
const prevConfigDir = process.env.HOMESTEAD_CONFIG_DIR;

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), 'homestead-tokens-test-'));
  process.env.HOMESTEAD_CONFIG_DIR = configDir;
});

afterEach(() => {
  rmSync(configDir, { recursive: true, force: true });
  if (prevConfigDir === undefined) delete process.env.HOMESTEAD_CONFIG_DIR;
  else process.env.HOMESTEAD_CONFIG_DIR = prevConfigDir;
});

describe('parseScopeSpec', () => {
  test('parses all, app, collection, filter, and deny specs', () => {
    expect(parseScopeSpec('write:all')).toEqual({
      capability: 'write',
      target_scope: 'all',
    });
    expect(parseScopeSpec('read:app:groceries')).toEqual({
      capability: 'read',
      target_scope: 'app',
      target_app: 'groceries',
    });
    expect(parseScopeSpec('manage:collection:grocery')).toEqual({
      capability: 'manage',
      target_scope: 'collection',
      resource_type: 'grocery',
    });
    expect(parseScopeSpec('read:collection:grocery:checked=false')).toEqual({
      capability: 'read',
      target_scope: 'collection',
      resource_type: 'grocery',
      filter: 'checked=false',
    });
    expect(parseScopeSpec('deny:write:collection:credential')).toEqual({
      capability: 'write',
      target_scope: 'collection',
      resource_type: 'credential',
      effect: 'deny',
    });
  });

  test('rejects malformed scope specs', () => {
    expect(() => parseScopeSpec('')).toThrow();
    expect(() => parseScopeSpec('write')).toThrow();
    expect(() => parseScopeSpec('admin:all')).toThrow();
    expect(() => parseScopeSpec('write:app:')).toThrow();
    expect(() => parseScopeSpec('write:collection:')).toThrow();
    expect(() => parseScopeSpec('write:groceries')).toThrow();
  });

  test('formatScope round-trips concisely', () => {
    expect(formatScope(parseScopeSpec('write:all'))).toBe('write:all');
    expect(formatScope(parseScopeSpec('write:app:chat'))).toBe('write:app:chat');
    expect(formatScope(parseScopeSpec('deny:read:collection:credential'))).toBe(
      'deny:read:collection:credential',
    );
  });
});

describe('parseExpires', () => {
  const fixedNow = new Date('2026-12-11T00:00:00Z');

  test('accepts relative durations and ISO dates', () => {
    expect(parseExpires('30d', fixedNow)).toBe('2027-01-10T00:00:00Z');
    expect(parseExpires('12h', fixedNow)).toBe('2026-12-11T12:00:00Z');
    expect(parseExpires('2027-06-01', fixedNow)).toBe('2027-06-01T00:00:00Z');
  });

  test('rejects invalid dates', () => {
    expect(() => parseExpires('not-a-date', fixedNow)).toThrow();
  });
});

describe('tokens CLI commands', () => {
  test('createTokenCmd posts scopes to /api/tokens using saved profile', async () => {
    saveProfile('default', {
      server: 'http://127.0.0.1:3000',
      token: 'sess_tok',
      email: 'alice@example.com',
      userId: 'u1',
    });

    let capturedUrl = '';
    let capturedAuth = '';
    let capturedBody: Record<string, unknown> = {};
    const out: string[] = [];

    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedAuth = (init?.headers as Record<string, string>).Authorization;
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Response.json({ id: 'pat_123', token: 'hsd_pat_secret_value' }, { status: 201 });
    }) as typeof fetch;

    const code = await createTokenCmd(
      {
        name: 'Fridge Display',
        scopes: ['write:all', 'deny:write:collection:credential'],
        raw: true,
      },
      { fetchFn: mockFetch, log: (l) => out.push(l) },
    );

    expect(code).toBe(0);
    expect(capturedUrl).toBe('http://127.0.0.1:3000/api/tokens');
    expect(capturedAuth).toBe('Bearer sess_tok');
    expect(capturedBody).toEqual({
      name: 'Fridge Display',
      scopes: [
        { capability: 'write', target_scope: 'all' },
        { capability: 'write', target_scope: 'collection', resource_type: 'credential', effect: 'deny' },
      ],
    });
    expect(out).toEqual(['hsd_pat_secret_value']);
  });

  test('createTokenCmd refuses empty scopes', async () => {
    const errors: string[] = [];
    const code = await createTokenCmd(
      { name: 'Empty', scopes: [] },
      { error: (l) => errors.push(l) },
    );
    expect(code).toBe(1);
    expect(errors[0]).toContain('--scope');
  });

  test('listTokensCmd fetches user personal-access-tokens and formats rows', async () => {
    saveProfile('default', {
      server: 'http://127.0.0.1:3000',
      token: 'sess_tok',
      email: 'alice@example.com',
      userId: 'u1',
    });

    const out: string[] = [];
    const mockFetch = (async (url: string | URL | Request) => {
      expect(String(url)).toBe('http://127.0.0.1:3000/api/aep/users/u1/personal-access-tokens');
      return Response.json({
        results: [
          {
            id: 'pat_1',
            name: 'Fridge Display',
            token_prefix: 'hsd_pat_abc123',
            scopes: [{ capability: 'write', target_scope: 'all' }],
          },
        ],
      });
    }) as typeof fetch;

    const code = await listTokensCmd({}, { fetchFn: mockFetch, log: (l) => out.push(l) });
    expect(code).toBe(0);
    expect(out[0]).toContain('pat_1');
    expect(out[0]).toContain('Fridge Display');
    expect(out[0]).toContain('write:all');
  });

  test('revokeTokenCmd sends DELETE /api/tokens/:id', async () => {
    saveProfile('default', {
      server: 'http://127.0.0.1:3000',
      token: 'sess_tok',
      email: 'alice@example.com',
      userId: 'u1',
    });

    let capturedMethod = '';
    let capturedUrl = '';
    const out: string[] = [];
    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedMethod = init?.method ?? 'GET';
      return Response.json({});
    }) as typeof fetch;

    const code = await revokeTokenCmd(
      { id: 'pat_1' },
      { fetchFn: mockFetch, log: (l) => out.push(l) },
    );
    expect(code).toBe(0);
    expect(capturedMethod).toBe('DELETE');
    expect(capturedUrl).toBe('http://127.0.0.1:3000/api/tokens/pat_1');
    expect(out[0]).toContain('Revoked');
  });
});
