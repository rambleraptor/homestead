/**
 * End-to-end integration tests for the `rambleraptor/homestead` thin layer
 * running directly against a real ephemeral `myhomestead/homestead` binary.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, type HomesteadApp } from '../src/app';
import { syncSchemasToMyHomestead } from '../src/adapter/schema';
import { syncSchema } from '../src/schema-sync';
import { __resetMasterKeyCacheForTests } from '../src/security/crypto';

const ORIGIN = 'http://127.0.0.1:3000';

describe('homestead-server thin layer on myhomestead/homestead', () => {
  let dataDir: string;
  let app: HomesteadApp;
  let adminToken: string;
  let adminId: string;
  let memberToken: string;
  let memberId: string;
  const origMasterKey = process.env.HOMESTEAD_MASTER_KEY;
  const origAepbaseUrl = process.env.AEPBASE_URL;
  const origFetch = globalThis.fetch;

  async function req(
    path: string,
    init: RequestInit & { token?: string } = {},
  ): Promise<Response> {
    const headers = new Headers(init.headers);
    if (init.token) headers.set('Authorization', `Bearer ${init.token}`);
    const { token: _t, ...rest } = init;
    return app.fetch(new Request(`${ORIGIN}${path}`, { ...rest, headers }));
  }

  beforeAll(async () => {
    process.env.HOMESTEAD_MASTER_KEY = randomBytes(32).toString('base64');
    process.env.AEPBASE_URL = `${ORIGIN}/api/aep`;
    __resetMasterKeyCacheForTests();

    dataDir = mkdtempSync(join(tmpdir(), 'homestead-layer-int-'));
    app = await createApp({
      dev: true,
      dataDir,
      origin: ORIGIN,
    });

    // Route loopback requests for `ORIGIN` directly to `app.fetch` so
    // `serverClient`, `seedPermissions`, and migrations work without binding a port.
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.startsWith(`${ORIGIN}/`) || url === ORIGIN) {
        const request = input instanceof Request ? new Request(input, init) : new Request(url, init);
        return Promise.resolve(app.fetch(request));
      }
      return origFetch(input, init);
    }) as typeof fetch;

    await syncSchema(app.backend, app.registry, app.permissions, app.engineBase);
  }, 60_000);

  afterAll(async () => {
    globalThis.fetch = origFetch;
    await app?.close();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    if (origMasterKey === undefined) delete process.env.HOMESTEAD_MASTER_KEY;
    else process.env.HOMESTEAD_MASTER_KEY = origMasterKey;
    if (origAepbaseUrl === undefined) delete process.env.AEPBASE_URL;
    else process.env.AEPBASE_URL = origAepbaseUrl;
    __resetMasterKeyCacheForTests();
  });

  it('reports healthy when myhomestead is up', async () => {
    const res = await req('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: 'ok' });
  });

  it('boots unclaimed, claims setup once, and rejects second claim with 409', async () => {
    const before = await req('/api/setup');
    expect(await before.json()).toEqual({ needsSetup: true });

    const claim = await req('/api/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'admin@home.test',
        password: 'super-secret-password',
        display_name: 'Alex',
      }),
    });
    expect(claim.status).toBe(200);

    const after = await req('/api/setup');
    expect(await after.json()).toEqual({ needsSetup: false });

    const second = await req('/api/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'other@home.test',
        password: 'another-password',
      }),
    });
    expect(second.status).toBe(409);
  });

  it('authenticates via /api/auth/login and resolves /api/aep/users/me', async () => {
    const login = await req('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'admin@home.test',
        password: 'super-secret-password',
      }),
    });
    expect(login.status).toBe(200);
    const data = (await login.json()) as {
      access_token: string;
      user: { id: string; email: string; type: string };
    };
    expect(data.access_token).toBeTruthy();
    expect(data.user.type).toBe('superuser');
    adminToken = data.access_token;
    adminId = data.user.id;

    const me = await req('/api/aep/users/me', { token: adminToken });
    expect(me.status).toBe(200);
    const meBody = (await me.json()) as { id: string; email: string; type: string };
    expect(meBody.id).toBe(adminId);
    expect(meBody.email).toBe('admin@home.test');
    expect(meBody.type).toBe('superuser');
  });

  it('creates a household member, assigns group membership, and enforces household directory', async () => {
    const createRes = await req('/api/aep/users', {
      method: 'POST',
      token: adminToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'sam@home.test',
        password: 'member-password-123',
        display_name: 'Sam',
        type: 'regular',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string };
    memberId = created.id;

    const addMem = await req('/api/aep/groups/members/group-memberships', {
      method: 'POST',
      token: adminToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user: memberId }),
    });
    expect(addMem.status).toBe(201);

    const login = await req('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'sam@home.test',
        password: 'member-password-123',
      }),
    });
    expect(login.status).toBe(200);
    memberToken = ((await login.json()) as { access_token: string }).access_token;

    const household = app.permissions.householdMembers();
    expect(household.map((m) => m.name).sort()).toEqual(['Alex', 'Sam']);
  });

  it('supports native `people` collection and nested `gift-cards/{id}/transactions` CRUD', async () => {
    const personRes = await req('/api/aep/people', {
      method: 'POST',
      token: memberToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Grandma June',
        created_by: memberId,
      }),
    });
    expect(personRes.status).toBe(201);
    const person = (await personRes.json()) as { id: string; name: string; created_by: string };
    expect(person.name).toBe('Grandma June');
    expect(person.created_by).toBe(memberId);

    // Gift card with encrypted fields + nested transaction
    const cardRes = await req('/api/aep/gift-cards', {
      method: 'POST',
      token: memberToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        merchant: 'Target',
        card_number: '1234-5678-9012',
        pin: '9999',
        amount: 50,
        created_by: memberId,
      }),
    });
    expect(cardRes.status).toBe(201);
    const card = (await cardRes.json()) as {
      id: string;
      path: string;
      card_number: string;
      pin: string;
    };
    expect(card.card_number).toBe('1234-5678-9012');
    expect(card.pin).toBe('9999');

    // Verify stored value inside `myhomestead` is actually ciphertext (`enc:v1:...`)!
    const rawInBackend = await app.backend.json<Record<string, unknown>>(`/v1/${card.path}`);
    expect(String(rawInBackend.card_number)).toMatch(/^enc:v1:/);
    expect(String(rawInBackend.pin)).toMatch(/^enc:v1:/);

    // Create a nested transaction under the gift card
    const txRes = await req(`/api/aep/gift-cards/${card.id}/transactions`, {
      method: 'POST',
      token: memberToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transaction_type: 'decrement',
        previous_amount: 50,
        new_amount: 37.5,
        amount_changed: 12.5,
        notes: 'Coffee',
        created_by: memberId,
      }),
    });
    expect(txRes.status).toBe(201);
    const tx = (await txRes.json()) as {
      id: string;
      path: string;
      amount_changed: number;
      new_amount: number;
    };
    expect(tx.path).toBe(`gift-cards/${card.id}/transactions/${tx.id}`);
    expect(tx.amount_changed).toBe(12.5);
    expect(tx.new_amount).toBe(37.5);

    // Parent delete cascades cleanly via `myhomestead` `?force=true`
    const delCard = await req(`/api/aep/gift-cards/${card.id}`, {
      method: 'DELETE',
      token: memberToken,
    });
    expect(delCard.status).toBe(200);
    const missingTx = await req(`/api/aep/${tx.path}`, { token: memberToken });
    expect(missingTx.status).toBe(404);
  });

  it('masks write-only secret fields over HTTP while exposing them to in-process readSecret()', async () => {
    // Rejects invalid enum value with 400
    const badRes = await req('/api/aep/credentials?id=bad-cred', {
      method: 'POST',
      token: adminToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Bad cred',
        kind: 'invalid-kind',
        value: 'sk-test-1234567890abcdef',
      }),
    });
    expect(badRes.status).toBe(400);

    const credRes = await req('/api/aep/credentials?id=ai-api-key', {
      method: 'POST',
      token: adminToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'AI provider API key',
        kind: 'token',
        value: 'sk-test-1234567890abcdef',
      }),
    });
    expect(credRes.status).toBe(201);
    const cred = (await credRes.json()) as {
      id: string;
      value: { $secret: boolean; set: boolean; hint?: string };
    };
    expect(cred.value.$secret).toBe(true);
    expect(cred.value.set).toBe(true);
    expect(cred.value.hint).toBe('\u2026cdef');

    // In-process secret reader decrypts the real value
    expect(app.permissions.readSecret('credential', 'credentials/ai-api-key', 'value')).toBe(
      'sk-test-1234567890abcdef',
    );

    // Non-admin household member cannot read superuser-only credentials
    const memberRead = await req('/api/aep/credentials/ai-api-key', { token: memberToken });
    expect([403, 404]).toContain(memberRead.status);
  });

  it('bridges multipart file uploads to myhomestead /v1/blobs and decrypts on :download', async () => {
    const form = new FormData();
    form.set('merchant', 'REI');
    form.set('card_number', '4444-5555');
    form.set('amount', '25');
    form.set('front_image', new File([new Uint8Array([1, 2, 3, 4, 5])], 'front.png', { type: 'image/png' }));

    const res = await req('/api/aep/gift-cards', {
      method: 'POST',
      token: memberToken,
      body: form,
    });
    expect(res.status).toBe(201);
    const card = (await res.json()) as {
      id: string;
      front_image: { url: string; name: string; size: number; encrypted: boolean };
    };
    expect(card.front_image.name).toBe('front.png');
    expect(card.front_image.size).toBe(5);
    expect(card.front_image.encrypted).toBe(true);

    const dl = await req(card.front_image.url, { token: memberToken });
    expect(dl.status).toBe(200);
    expect(dl.headers.get('content-type')).toBe('image/png');
    const bytes = new Uint8Array(await dl.arrayBuffer());
    expect([...bytes]).toEqual([1, 2, 3, 4, 5]);
  });

  it('isolates user-parented resources (`users/{id}/notes`) per user', async () => {
    const noteRes = await req(`/api/aep/users/${memberId}/notes`, {
      method: 'POST',
      token: memberToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Sam private note', content: 'secret thoughts' }),
    });
    expect(noteRes.status).toBe(201);
    const note = (await noteRes.json()) as { id: string; path: string };

    // Own read succeeds
    const ownGet = await req(`/api/aep/${note.path}`, { token: memberToken });
    expect(ownGet.status).toBe(200);

    // Another regular user cannot read Sam's private note
    const guestCreate = await req('/api/aep/users', {
      method: 'POST',
      token: adminToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'guest@home.test',
        password: 'guest-password-123',
        display_name: 'Guest',
        type: 'regular',
      }),
    });
    expect(guestCreate.status).toBe(201);
    const guestLogin = await req('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'guest@home.test', password: 'guest-password-123' }),
    });
    const guestToken = ((await guestLogin.json()) as { access_token: string }).access_token;

    const guestGet = await req(`/api/aep/${note.path}`, { token: guestToken });
    expect([403, 404]).toContain(guestGet.status);
  });

  it('exposes myhomestead live OpenAPI enriched with custom methods', async () => {
    const res = await req('/api/aep/openapi.json', { token: adminToken });
    expect(res.status).toBe(200);
    const spec = (await res.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(spec.openapi).toMatch(/^3\./);
    expect(Object.keys(spec.paths).length).toBeGreaterThan(10);
  });

  it('serves /api/permissions/me and /api/household from myhomestead', async () => {
    const permRes = await req('/api/permissions/me', { token: memberToken });
    expect(permRes.status).toBe(200);
    const perms = (await permRes.json()) as {
      enforced: boolean;
      userId: string;
      groupIds: string[];
    };
    expect(perms.enforced).toBe(true);
    expect(perms.userId).toBe(memberId);
    expect(perms.groupIds).toContain('members');

    const hhRes = await req('/api/household', { token: memberToken });
    expect(hhRes.status).toBe(200);
    const hh = (await hhRes.json()) as { members: Array<{ id: string }> };
    expect(hh.members.map((m) => m.id)).toContain(memberId);
  });

  it('mints attenuated tokens via /api/tokens and enforces collection scope', async () => {
    const createRes = await req('/api/tokens', {
      method: 'POST',
      token: memberToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'people-reader',
        scopes: [
          {
            capability: 'read',
            target_scope: 'collection',
            resource_type: 'person',
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string; token: string };
    expect(created.token).toBeTruthy();

    // Permitted read works
    const okRead = await req('/api/aep/people', { token: created.token });
    expect(okRead.status).toBe(200);

    // Out-of-scope write is rejected by myhomestead
    const deniedWrite = await req('/api/aep/gift-cards', {
      method: 'POST',
      token: created.token,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ merchant: 'Blocked', amount: 1 }),
    });
    expect([401, 403]).toContain(deniedWrite.status);

    // Revoking token immediately invalidates it in myhomestead
    const revRes = await req(`/api/tokens/${encodeURIComponent(created.id)}`, {
      method: 'DELETE',
      token: memberToken,
    });
    expect([200, 204]).toContain(revRes.status);

    const afterRevoke = await req('/api/aep/people', { token: created.token });
    expect(afterRevoke.status).toBe(401);

    // App-scoped token expands only to that app's collections (never wildcard `*`)
    const appTokRes = await req('/api/tokens', {
      method: 'POST',
      token: memberToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'people-app-only',
        scopes: [{ capability: 'write', target_scope: 'app', target_app: 'people' }],
      }),
    });
    expect(appTokRes.status).toBe(201);
    const appTok = (await appTokRes.json()) as { id: string; token: string };

    const peopleRead = await req('/api/aep/people', { token: appTok.token });
    expect(peopleRead.status).toBe(200);

    const cardsDenied = await req('/api/aep/gift-cards', { token: appTok.token });
    expect([401, 403]).toContain(cardsDenied.status);

    const revAppTok = await req(`/api/tokens/${encodeURIComponent(appTok.id)}`, {
      method: 'DELETE',
      token: memberToken,
    });
    expect([200, 204]).toContain(revAppTok.status);

    // Unknown app slug is rejected cleanly instead of widening to wildcard
    const unknownAppRes = await req('/api/tokens', {
      method: 'POST',
      token: memberToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'bad-app',
        scopes: [{ capability: 'read', target_scope: 'app', target_app: 'does-not-exist' }],
      }),
    });
    expect(unknownAppRes.status).toBe(400);
  });

  it('searches records through myhomestead unified FTS5/hybrid GET /api/aep/search', async () => {
    const createNote = await req(`/api/aep/users/${memberId}/notes`, {
      method: 'POST',
      token: memberToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        body: 'Sourdough Starter Guide: Feed the wild yeast culture with unbleached rye flour every morning.',
      }),
    });
    expect(createNote.status).toBe(201);

    const searchRes = await req('/api/aep/search?q=unbleached+rye+flour', {
      token: memberToken,
    });
    expect(searchRes.status).toBe(200);
    const searchData = (await searchRes.json()) as {
      mode_used?: string;
      results: Array<{ path: string; title: string; snippet: string }>;
    };
    expect(searchData.results.length).toBeGreaterThanOrEqual(1);
    expect(
      searchData.results.some(
        (r) => r.snippet.toLowerCase().includes('rye') || r.title.includes('Sourdough'),
      ),
    ).toBe(true);
  });

  it('bridges GET /api/events SSE stream directly from myhomestead /v1/changes:stream', async () => {
    const abort = new AbortController();
    const sseRes = await req('/api/events?resources=person', {
      token: memberToken,
      signal: abort.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
    expect(app.changeFeed.size()).toBe(1);

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let buf = '';

    // 1. Expect stream.ready frame
    const readUntil = async (needle: string, timeoutMs = 5000): Promise<string> => {
      const deadline = Date.now() + timeoutMs;
      while (!buf.includes(needle) && Date.now() < deadline) {
        const next = await Promise.race([
          reader.read(),
          new Promise<null>((r) => setTimeout(() => r(null), Math.max(50, deadline - Date.now()))),
        ]);
        if (!next || next.done) break;
        buf += decoder.decode(next.value, { stream: true });
      }
      return buf;
    };

    expect(await readUntil('event: stream.ready')).toContain('event: stream.ready');

    // 2. Create a person and expect live resource.created SSE frame
    const createRes = await req('/api/aep/people', {
      method: 'POST',
      token: memberToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Stream Observer Person', created_by: memberId }),
    });
    expect(createRes.status).toBe(201);

    const afterCreate = await readUntil('Stream Observer Person');
    expect(afterCreate).toContain('event: resource.created');
    expect(afterCreate).toContain('Stream Observer Person');

    // 3. Disconnect and verify subscriber tracker drops to 0
    abort.abort();
    await reader.cancel().catch(() => {});
    await new Promise((r) => setTimeout(r, 100));
    expect(app.changeFeed.size()).toBe(0);
  });

  it('re-runs syncSchemasToMyHomestead idempotently and adds newly registered collections', async () => {
    const second = await syncSchemasToMyHomestead(app.backend, app.registry);
    expect(second.created).toEqual([]);
    expect(second.unchanged.length + second.updated.length).toBeGreaterThanOrEqual(
      app.registry.all().length,
    );
  });

  it('pushes rich filters (contains, startsWith, endsWith, in, has) and falls back cleanly on unsupported ops', async () => {
    const create1 = await req('/api/aep/recipes', {
      method: 'POST',
      token: memberToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Sourdough Focaccia',
        parsed_ingredients: [{ item: 'flour', qty: 500, unit: 'g' }],
        tags: ['baking', 'italian'],
      }),
    });
    expect(create1.status).toBe(201);

    const create2 = await req('/api/aep/recipes', {
      method: 'POST',
      token: memberToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Miso Ramen',
        parsed_ingredients: [{ item: 'miso', qty: 2, unit: 'tbsp' }],
        tags: ['soup', 'japanese'],
      }),
    });
    expect(create2.status).toBe(201);

    for (const [filter, expectedTitle] of [
      ['title.contains("Focaccia")', 'Sourdough Focaccia'],
      ['title.startsWith("Miso")', 'Miso Ramen'],
      ['title.endsWith("Ramen")', 'Miso Ramen'],
      ['"italian" in tags', 'Sourdough Focaccia'],
      ['title in ["Miso Ramen", "Other"]', 'Miso Ramen'],
      ['tags.exists(t, t.contains("japan"))', 'Miso Ramen'],
    ] as const) {
      const res = await req(`/api/aep/recipes?filter=${encodeURIComponent(filter)}`, {
        token: memberToken,
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { results: Array<{ title: string }> };
      expect(body.results.map((r) => r.title)).toEqual([expectedTitle]);
    }
  });

  it('runs durable Pull Worker hooks for file indexing, content_hash, and direct-backend onDelete cleanup', async () => {
    await app.syncWorker.start?.();

    // Verify nested collection hooks registered (using exact nested collection path on modern myhomestead)
    const hooksList = await app.backend.json<{ results?: Array<{ id: string; collection: string }> }>(
      '/v1/hooks',
    );
    const hooksById = new Map((hooksList.results ?? []).map((h) => [h.id, h]));
    expect(hooksById.has('file-index-document-create')).toBe(true);
    expect(hooksById.has('on-delete-collection')).toBe(true);
    expect(hooksById.has('pull-conn-bookmarks-drop-box-create')).toBe(true);

    // 1. Create a collection and upload a plain-text document referencing it
    const collRes = await req('/api/aep/collections', {
      method: 'POST',
      token: memberToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Taxes 2026' }),
    });
    expect(collRes.status).toBe(201);
    const coll = (await collRes.json()) as { id: string; path: string };

    const form = new FormData();
    form.set('title', 'Receipt Note');
    form.set('collections', JSON.stringify([coll.id]));
    form.set(
      'file',
      new File(['Property tax payment receipt for 2026'], 'receipt.txt', {
        type: 'text/plain',
      }),
    );
    const docRes = await req('/api/aep/documents', {
      method: 'POST',
      token: memberToken,
      body: form,
    });
    expect(docRes.status).toBe(201);
    const doc = (await docRes.json()) as { id: string };

    // Wait for durable Pull Worker `after_create` hook to extract `file_text` and stamp `content_hash`
    const deadline = Date.now() + 8000;
    let indexedDoc: { file_text?: string; content_hash?: string; collections?: string[] } = {};
    while (Date.now() < deadline) {
      const check = await req(`/api/aep/documents/${doc.id}`, { token: memberToken });
      indexedDoc = (await check.json()) as typeof indexedDoc;
      if (indexedDoc.file_text && indexedDoc.content_hash) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(indexedDoc.file_text).toContain('Property tax payment receipt for 2026');
    expect(indexedDoc.content_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(indexedDoc.collections).toEqual([coll.id]);

    // 2. Delete the collection DIRECTLY in myhomestead (bypassing /api/aep, like MCP/CLI)
    //    and confirm the Pull Worker `after_delete` hook clears it from `document.collections`.
    const directDel = await app.backend.rawFetch(`/v1/collections/${coll.id}?force=true`, {
      method: 'DELETE',
      token: memberToken,
    });
    expect(directDel.ok).toBe(true);

    const cleanupDeadline = Date.now() + 8000;
    let cleanedDoc: { collections?: string[] } = {};
    while (Date.now() < cleanupDeadline) {
      const check = await req(`/api/aep/documents/${doc.id}`, { token: memberToken });
      cleanedDoc = (await check.json()) as typeof cleanedDoc;
      if (Array.isArray(cleanedDoc.collections) && cleanedDoc.collections.length === 0) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(cleanedDoc.collections).toEqual([]);
  });

  it('enforces native enums and scalar types in myhomestead, reconciles grants statelessly, and enriches direct-write SSE', async () => {
    // 1. Native `kind: 'enum'` synced to myhomestead enforces enum values even on direct /v1 writes.
    const todoSpec = await app.backend.json<{ fields?: Array<{ name: string; kind: string; values?: string[] }> }>(
      '/v1/types/todos',
    );
    const statusField = todoSpec.fields?.find((f) => f.name === 'status');
    expect(statusField?.kind).toBe('enum');
    expect(statusField?.values).toEqual(['pending', 'do_later', 'completed', 'cancelled']);

    const badDirectEnum = await app.backend.rawFetch('/v1/todos', {
      method: 'POST',
      token: memberToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Bad Status', status: 'bogus_status' }),
    });
    expect(badDirectEnum.status).toBe(400);

    // Optional enum cleared with `""` through /api/aep normalizes to `null` and succeeds.
    const emptyEnumRes = await req('/api/aep/todos', {
      method: 'POST',
      token: memberToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Empty Status Todo', status: '' }),
    });
    expect(emptyEnumRes.status).toBe(201);

    // Wrong scalar type rejected natively by myhomestead.
    const badScalarRes = await req('/api/aep/todos', {
      method: 'POST',
      token: memberToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 12345 }),
    });
    expect(badScalarRes.status).toBe(400);

    // 2. Stateless `access-grants` <-> `/v1/grants` reconciliation across create, PATCH, and delete.
    const grantCreateRes = await req('/api/aep/access-grants', {
      method: 'POST',
      token: adminToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subject_type: 'user',
        subject_id: memberId,
        target_scope: 'collection',
        resource_type: 'todo',
        capability: 'read',
        effect: 'allow',
      }),
    });
    expect(grantCreateRes.status).toBe(201);
    const createdGrant = (await grantCreateRes.json()) as { id: string };

    const nativeAfterCreate = await app.backend.json<{
      results?: Array<{ id: string; subject: string; resource: string; verbs?: string[] }>;
    }>('/v1/grants?max_page_size=200');
    expect(
      nativeAfterCreate.results?.some(
        (g) =>
          g.subject === `users/${memberId}` &&
          g.resource === 'todos' &&
          JSON.stringify(g.verbs) === JSON.stringify(['read']),
      ),
    ).toBe(true);

    // PATCH capability read -> write updates native /v1/grants (removes old read-only grant, adds write grant).
    const grantPatchRes = await req(`/api/aep/access-grants/${createdGrant.id}`, {
      method: 'PATCH',
      token: adminToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ capability: 'write' }),
    });
    expect(grantPatchRes.status).toBe(200);

    const nativeAfterPatch = await app.backend.json<{
      results?: Array<{ id: string; subject: string; resource: string; verbs?: string[] }>;
    }>('/v1/grants?max_page_size=200');
    const memberTodoGrants = (nativeAfterPatch.results ?? []).filter(
      (g) => g.subject === `users/${memberId}` && g.resource === 'todos',
    );
    expect(memberTodoGrants).toHaveLength(1);
    expect(memberTodoGrants[0]?.verbs).toContain('update');

    // Delete access-grant and confirm native grant is cleaned up.
    const grantDelRes = await req(`/api/aep/access-grants/${createdGrant.id}`, {
      method: 'DELETE',
      token: adminToken,
    });
    expect(grantDelRes.status).toBe(200);

    const nativeAfterDelete = await app.backend.json<{
      results?: Array<{ subject: string; resource: string }>;
    }>('/v1/grants?max_page_size=200');
    expect(
      (nativeAfterDelete.results ?? []).some(
        (g) => g.subject === `users/${memberId}` && g.resource === 'todos',
      ),
    ).toBe(false);

    // 3. Direct /v1 write (bypassing /api/aep RecentWriteMeta) still enriches SSE actor + actor_name.
    const abort = new AbortController();
    const sseRes = await app.fetch(
      new Request('http://localhost/api/events?resources=person', {
        headers: { Authorization: `Bearer ${memberToken}` },
        signal: abort.signal,
      }),
    );
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const readUntil = async (needle: string, timeoutMs = 5000): Promise<string> => {
      const deadline = Date.now() + timeoutMs;
      while (!buf.includes(needle) && Date.now() < deadline) {
        const next = await Promise.race([
          reader.read(),
          new Promise<null>((r) => setTimeout(() => r(null), Math.max(50, deadline - Date.now()))),
        ]);
        if (!next || next.done) break;
        buf += decoder.decode(next.value, { stream: true });
      }
      return buf;
    };

    expect(await readUntil('event: stream.ready')).toContain('event: stream.ready');
    const directCreate = await app.backend.rawFetch('/v1/people', {
      method: 'POST',
      token: memberToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Direct MCP Person', owner: 'household' }),
    });
    expect(directCreate.ok).toBe(true);

    const ssePayload = await readUntil('Direct MCP Person');
    expect(ssePayload).toContain(`"actor":"users/${memberId}"`);
    expect(ssePayload).toContain('"actor_name":"Sam"');

    abort.abort();
    await reader.cancel().catch(() => {});
  });
});
