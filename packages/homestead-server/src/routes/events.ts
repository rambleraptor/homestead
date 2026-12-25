/**
 * `GET /api/events` — Server-Sent Events stream of record changes, bridged
 * directly from `myhomestead/homestead`'s `GET /v1/changes:stream`.
 *
 * Because the upstream stream authenticates with the caller's own bearer token,
 * `myhomestead` natively enforces per-subscriber visibility, field redaction,
 * `Last-Event-ID` cursor resumption, and instant live revocation disconnect.
 */

import { Hono } from 'hono';
import { transformReadRecord } from '../adapter/fields';
import { mapBackendPathToPublic, type AdapterRegistry } from '../adapter/registry';
import type { MyHomesteadBackend } from '../backend/process';

export const EVENT_STREAM_VERSION = 1;
const MAX_RESOURCE_FILTERS = 100;
const MAX_SSE_GLOBAL = 200;

export interface FeedEvent {
  id: string;
  type: 'resource.created' | 'resource.updated' | 'resource.deleted';
  data: {
    resource: string;
    path: string;
    id: string;
    actor?: string;
    actor_name?: string;
    origin?: string;
    update_time: string;
    record?: Record<string, unknown>;
  };
}

function bearerToken(req: Request): string {
  const header = req.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1]!.trim() : '';
}

function resourceFilter(raw: string | undefined): Set<string> | null {
  if (!raw) return null;
  const names = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[a-z0-9-]+$/.test(s))
    .slice(0, MAX_RESOURCE_FILTERS);
  return names.length > 0 ? new Set(names) : null;
}

export function frameEvent(event: FeedEvent): string {
  return `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

export interface ChangeFeedTracker {
  /** Number of currently connected `/api/events` SSE clients. */
  size(): number;
  /** Abort all open upstream `/v1/changes:stream` connections cleanly. */
  closeAll(): void;
}

export interface RecentWriteMeta {
  actor?: string;
  origin?: string;
}

export function makeEventsRoute(
  backend: MyHomesteadBackend,
  registry: AdapterRegistry,
  lookupWriteMeta?: (publicPath: string) => RecentWriteMeta | undefined,
  lookupUserName?: (actor: string) => string | undefined,
): { app: Hono; tracker: ChangeFeedTracker } {
  const app = new Hono();
  const active = new Set<AbortController>();

  const tracker: ChangeFeedTracker = {
    size: () => active.size,
    closeAll: () => {
      for (const ctrl of [...active]) {
        ctrl.abort();
      }
      active.clear();
    },
  };

  app.get('/', async (c) => {
    const token = bearerToken(c.req.raw);
    if (!token) {
      return c.json({ error: { code: 401, message: 'missing or invalid bearer token' } }, 401);
    }
    if (active.size >= MAX_SSE_GLOBAL) {
      return c.json({ error: { code: 429, message: 'too many active event streams' } }, 429);
    }

    const resources = resourceFilter(c.req.query('resources'));
    const lastEventId = c.req.header('last-event-id') ?? null;

    // Build upstream `/v1/changes:stream` query parameters.
    const qs = new URLSearchParams();
    if (resources && resources.size > 0) {
      const colls: string[] = [];
      for (const singular of resources) {
        const reg = registry.getBySingular(singular);
        if (reg) colls.push(reg.backendCollectionKey);
      }
      if (colls.length > 0) qs.set('collections', colls.join(','));
    }
    if (lastEventId) {
      qs.set('since', lastEventId);
    }

    const abort = new AbortController();
    const onClientAbort = () => abort.abort();
    c.req.raw.signal?.addEventListener('abort', onClientAbort, { once: true });

    const upstreamHeaders: Record<string, string> = {
      Accept: 'text/event-stream',
    };
    if (lastEventId) upstreamHeaders['Last-Event-ID'] = lastEventId;

    let upstream: Response;
    try {
      upstream = await backend.rawFetch(
        `/v1/changes:stream${qs.toString() ? `?${qs.toString()}` : ''}`,
        {
          method: 'GET',
          token,
          headers: upstreamHeaders,
          signal: abort.signal,
        },
      );
    } catch {
      c.req.raw.signal?.removeEventListener('abort', onClientAbort);
      return new Response(null, { status: 499 });
    }

    if (!upstream.ok || !upstream.body) {
      c.req.raw.signal?.removeEventListener('abort', onClientAbort);
      return c.json(
        { error: { code: upstream.status, message: 'unable to open event stream' } },
        upstream.status === 401 ? 401 : 502,
      );
    }

    active.add(abort);
    const cleanup = () => {
      active.delete(abort);
      c.req.raw.signal?.removeEventListener('abort', onClientAbort);
    };

    const upstreamReader = upstream.body.getReader();
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();

    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        let buffer = '';
        let closed = false;
        const write = (chunk: string) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            closed = true;
            abort.abort();
          }
        };

        try {
          while (!closed) {
            const { value, done } = await upstreamReader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            // Split complete SSE frames separated by blank lines.
            let sepIdx: number;
            while ((sepIdx = buffer.indexOf('\n\n')) !== -1) {
              const rawFrame = buffer.slice(0, sepIdx);
              buffer = buffer.slice(sepIdx + 2);
              const translated = translateUpstreamFrame(
                rawFrame,
                registry,
                resources,
                Boolean(lastEventId),
                lookupWriteMeta,
                lookupUserName,
              );
              if (translated) write(translated);
            }
          }
        } catch {
          // Upstream closed or client disconnected.
        } finally {
          closed = true;
          cleanup();
          try {
            controller.close();
          } catch {
            // already closed
          }
        }
      },
      cancel() {
        abort.abort();
        cleanup();
        void upstreamReader.cancel().catch(() => {});
      },
    });

    return new Response(body, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  });

  return { app, tracker };
}

function translateUpstreamFrame(
  rawFrame: string,
  registry: AdapterRegistry,
  resourceFilterSet: Set<string> | null,
  hadLastEventId: boolean,
  lookupWriteMeta?: (publicPath: string) => RecentWriteMeta | undefined,
  lookupUserName?: (actor: string) => string | undefined,
): string | null {
  let eventName = '';
  let eventId = '';
  const dataLines: string[] = [];
  for (const line of rawFrame.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('event:')) eventName = line.slice(6).trim();
    else if (line.startsWith('id:')) eventId = line.slice(3).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
  }
  if (dataLines.length === 0) return null;
  const rawData = dataLines.join('\n');

  if (eventName === 'ready') {
    let cursor = eventId || '0';
    try {
      const parsed = JSON.parse(rawData) as { cursor?: string | number };
      if (parsed.cursor !== undefined) cursor = String(parsed.cursor);
    } catch {
      // ignore
    }
    const ready = {
      version: EVENT_STREAM_VERSION,
      resumed: hadLastEventId,
      last_event_id: cursor,
    };
    return `retry: 5000\nevent: stream.ready\ndata: ${JSON.stringify(ready)}\n\n`;
  }

  if (eventName !== 'upsert' && eventName !== 'remove') {
    return null;
  }

  let payload: {
    op?: string;
    path?: string;
    time?: string;
    cursor?: string | number;
    actor?: string;
    record?: Record<string, unknown>;
  };
  try {
    payload = JSON.parse(rawData) as typeof payload;
  } catch {
    return null;
  }

  const backendPath = payload.path ?? '';
  if (!backendPath) return null;
  const publicPath = mapBackendPathToPublic(backendPath);
  const resolved = registry.resolvePath(`/${publicPath}`);
  const reg = resolved?.resource;
  if (!reg) return null;
  if (resourceFilterSet && !resourceFilterSet.has(reg.def.singular)) return null;

  const cursorId = String(payload.cursor ?? eventId ?? '');
  const record =
    payload.record && eventName === 'upsert'
      ? transformReadRecord(reg, payload.record)
      : undefined;

  const isCreate =
    eventName === 'upsert' &&
    (payload.record?.etag === '"r1"' ||
      Boolean(record && record.create_time && record.create_time === record.update_time));
  const type: FeedEvent['type'] =
    eventName === 'remove'
      ? 'resource.deleted'
      : isCreate
        ? 'resource.created'
        : 'resource.updated';

  const meta = lookupWriteMeta?.(publicPath);
  const recordCreator =
    typeof payload.record?.created_by === 'string' &&
    payload.record.created_by.startsWith('users/')
      ? payload.record.created_by
      : undefined;
  const rawActor = meta?.actor ?? payload.actor ?? (isCreate ? recordCreator : undefined);
  const actor =
    typeof rawActor === 'string' && rawActor
      ? rawActor.includes('/')
        ? rawActor
        : `users/${rawActor}`
      : undefined;
  const actorName = actor ? lookupUserName?.(actor) : undefined;

  return frameEvent({
    id: cursorId,
    type,
    data: {
      resource: reg.def.singular,
      path: publicPath,
      id: resolved.recordId ?? String(record?.id ?? ''),
      ...(actor ? { actor } : {}),
      ...(actorName ? { actor_name: actorName } : {}),
      ...(meta?.origin ? { origin: meta.origin } : {}),
      update_time: String(record?.update_time ?? payload.time ?? new Date().toISOString()),
      ...(record ? { record } : {}),
    },
  });
}
