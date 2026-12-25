/**
 * Injection seam for backend-native hybrid search (`myhomestead` `GET /v1/search`).
 *
 * Core can't import the server's backend client (dependency direction is
 * server → core), so the server installs a {@link HybridSearchBackend} at
 * boot — exactly like `setAiConfig`. Consumers (e.g. the chat search tool)
 * read it via {@link getHybridSearch}.
 */

export interface HybridSearchHit {
  /** Collection key or plural name (e.g. `documents`, `users/notes`). */
  collection: string;
  /** Public record path when provided by the backend (e.g. `users/u1/notes/n1`). */
  path?: string;
  /** Record ID within the collection. */
  id: string;
  /** Title extracted by the backend (if available). */
  title?: string;
  /** Highlighted or matched passage/snippet. */
  snippet: string;
  /** Relevance score. */
  score: number;
}

export interface HybridSearchBackend {
  search(opts: {
    token: string;
    query: string;
    collections?: string[];
    limit: number;
  }): Promise<HybridSearchHit[]>;
}

let currentHybrid: HybridSearchBackend | null = null;

/** Install a backend-native hybrid search provider (e.g. `myhomestead` `GET /v1/search`). */
export function setHybridSearch(backend: HybridSearchBackend | null): void {
  currentHybrid = backend;
}

/** The active hybrid search backend, or null when not wired. */
export function getHybridSearch(): HybridSearchBackend | null {
  return currentHybrid;
}
