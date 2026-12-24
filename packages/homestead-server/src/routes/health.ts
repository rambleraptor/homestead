/**
 * Readiness check — probes the `myhomestead` backend instead of a local SQLite
 * database. Reports 503 when `myhomestead` is unreachable.
 */

import { Hono } from 'hono';
import type { MyHomesteadBackend } from '../backend/process';
import { log } from '../log';

export function makeHealthRoute(backend: Pick<MyHomesteadBackend, 'healthCheck'>): Hono {
  const app = new Hono();
  app.get('/', async (c) => {
    try {
      const ok = await backend.healthCheck();
      if (!ok) {
        return c.json({ ok: false, status: 'error', error: 'myhomestead backend unreachable' }, 503);
      }
      return c.json({ ok: true, status: 'ok' });
    } catch (err) {
      log.error('health check failed: myhomestead unreachable', { err });
      return c.json({ ok: false, status: 'error', error: 'myhomestead backend unreachable' }, 503);
    }
  });
  return app;
}
