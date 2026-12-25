/**
 * Tests for the unified household hybrid-search chat tool backed by
 * `myhomestead/homestead`'s `GET /v1/search`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  setHybridSearch,
  type HybridSearchBackend,
  type HybridSearchHit,
} from '../../vectors/store';
import { makeSearchTool, SEARCH_TOOL_NAME } from '../search-tool';
import type { ResourceDefinition } from '../../../resources/types';

const DOC_DEF: ResourceDefinition = {
  singular: 'document',
  plural: 'documents',
  fields: { file: { type: 'file', ai: { embed: true } } },
};
const TODO_DEF: ResourceDefinition = {
  singular: 'todo',
  plural: 'todos',
  fields: { title: { type: 'string' } },
};
const NOTE_DEF: ResourceDefinition = {
  singular: 'note',
  plural: 'notes',
  parents: ['user'],
  fields: { body: { type: 'string' } },
};

function fakeHybrid(hits: HybridSearchHit[]): HybridSearchBackend & {
  search: ReturnType<typeof vi.fn>;
} {
  return {
    search: vi.fn(async () => hits),
  };
}

afterEach(() => {
  setHybridSearch(null);
  vi.clearAllMocks();
});

describe('makeSearchTool — gating', () => {
  it('is null when the hybrid search backend is not wired', () => {
    expect(makeSearchTool({ defs: [DOC_DEF, TODO_DEF], token: 't' })).toBeNull();
  });

  it('is null when defs is empty even if hybrid search is wired', () => {
    setHybridSearch(fakeHybrid([]));
    expect(makeSearchTool({ defs: [], token: 't' })).toBeNull();
  });

  it('registers across all resources (not only embedded file resources) when hybrid search is wired', () => {
    setHybridSearch(fakeHybrid([]));
    expect(SEARCH_TOOL_NAME).toBe('search_household');
    expect(makeSearchTool({ defs: [TODO_DEF, NOTE_DEF], token: 't' })).not.toBeNull();
  });
});

describe('makeSearchTool — execute', () => {
  type ExecuteFn = (
    args: { query: string; resources?: string[]; limit?: number },
    opts: never,
  ) => Promise<{ results: Array<Record<string, unknown>> }>;

  it('queries hybrid search across all collections when resources is omitted', async () => {
    const backend = fakeHybrid([
      {
        collection: 'notes',
        path: 'users/u1/notes/n1',
        id: 'n1',
        title: 'Sourdough Starter',
        snippet: 'Feed with unbleached rye flour',
        score: 0.91234,
      },
      {
        collection: 'documents',
        path: 'documents/d1',
        id: 'd1',
        title: 'Tax Return',
        snippet: 'adjusted gross income',
        score: 0.8,
      },
    ]);
    setHybridSearch(backend);
    const t = makeSearchTool({ defs: [DOC_DEF, TODO_DEF, NOTE_DEF], token: 'tok-1' })!;
    const execute = t.execute as unknown as ExecuteFn;

    const out = await execute({ query: 'rye flour' }, {} as never);
    expect(backend.search).toHaveBeenCalledWith({
      token: 'tok-1',
      query: 'rye flour',
      collections: undefined,
      limit: 8,
    });
    expect(out.results).toEqual([
      {
        resource: 'notes',
        path: 'users/u1/notes/n1',
        id: 'n1',
        title: 'Sourdough Starter',
        snippet: 'Feed with unbleached rye flour',
        score: 0.9123,
      },
      {
        resource: 'documents',
        path: 'documents/d1',
        id: 'd1',
        title: 'Tax Return',
        snippet: 'adjusted gross income',
        score: 0.8,
      },
    ]);
  });

  it('passes narrowed resources and clamped limit through to hybrid search', async () => {
    const backend = fakeHybrid([]);
    setHybridSearch(backend);
    const t = makeSearchTool({ defs: [DOC_DEF, TODO_DEF, NOTE_DEF], token: 'tok-2' })!;
    const execute = t.execute as unknown as ExecuteFn;

    await execute({ query: 'groceries', resources: ['todos'], limit: 50 }, {} as never);
    expect(backend.search).toHaveBeenCalledWith({
      token: 'tok-2',
      query: 'groceries',
      collections: ['todos'],
      limit: 20,
    });
  });
});
