/**
 * The chat assistant's unified household search tool, backed directly by
 * `myhomestead/homestead`'s hybrid FTS5 + semantic `GET /v1/search`.
 *
 * Auto-registered whenever the hybrid search backend is wired (at server boot)
 * and the caller has searchable resources. Because `myhomestead` authenticates
 * `/v1/search` with the caller's own bearer token and natively enforces
 * Permissions v2 visibility and field redaction, no redundant per-hit re-fetch
 * is needed.
 */

import { z } from 'zod';
import { tool } from '../ai/generate';
import type { ResourceDefinition } from '../../resources/types';
import { getHybridSearch } from '../vectors/store';

/** The tool's exposed name, referenced by the system prompt. */
export const SEARCH_TOOL_NAME = 'search_household';

const MAX_LIMIT = 20;
const DEFAULT_LIMIT = 8;

/**
 * Build the household search tool, or return null when the hybrid search
 * backend is not wired or no searchable resources exist.
 */
export function makeSearchTool(opts: {
  defs: ResourceDefinition[];
  token: string;
}) {
  const hybrid = getHybridSearch();
  if (!hybrid || opts.defs.length === 0) {
    return null;
  }

  const plurals = [...new Set(opts.defs.map((d) => d.plural))];

  const resourcesParam = z
    .array(z.enum(plurals as [string, ...string[]]))
    .optional()
    .describe('Optional list of collection plurals to narrow the search. Omit to search all.');

  const inputSchema = z.object({
    query: z.string().describe('Keywords or natural-language question to search for across the household.'),
    resources: resourcesParam,
    limit: z
      .number()
      .int()
      .optional()
      .describe(`Max results to return (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}).`),
  });

  return tool({
    description:
      'Search across all household records and uploaded documents (' +
      plurals.join(', ') +
      ') using hybrid full-text and semantic search. Use this when looking up ' +
      'notes, recipes, documents, people, todos, bookmarks, or anything where ' +
      'you want to find matches by keywords or meaning across collections. ' +
      'Returns matching titles, snippets, resource types, and paths you can ' +
      'cite or fetch in full.',
    inputSchema,
    execute: async (args: z.infer<typeof inputSchema>) => {
      const activeHybrid = getHybridSearch();
      if (!activeHybrid) {
        return { error: 'Household search is not available.' };
      }

      const limit = Math.min(Math.max(args.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
      const wantCollections = args.resources?.length ? args.resources : undefined;

      const hits = await activeHybrid.search({
        token: opts.token,
        query: args.query,
        collections: wantCollections,
        limit,
      });

      const results = hits.slice(0, limit).map((hit) => ({
        resource: hit.collection,
        ...(hit.path ? { path: hit.path } : {}),
        id: hit.id,
        ...(hit.title ? { title: hit.title } : {}),
        snippet: hit.snippet || hit.title || '',
        score: Number(hit.score.toFixed(4)),
      }));

      return { results };
    },
  });
}
