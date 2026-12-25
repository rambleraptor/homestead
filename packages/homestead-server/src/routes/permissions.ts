/**
 * `/api/permissions/*` — permission context for the client `can()` mirror and
 * the admin UI, backed by `myhomestead/homestead` groups, grants, and roles.
 */

import { Hono } from 'hono';
import type { AdapterPermissions } from '../adapter/permissions';

export interface PermissionsAuthResult {
  user: { id: string; type: 'superuser' | 'regular' };
  groups?: string[];
}

export type AuthFn = (request: Request) => Promise<PermissionsAuthResult | null>;

export function makePermissionsRoute(
  permissions: Pick<AdapterPermissions, 'permissionContextForUser'>,
  authFn: AuthFn,
): Hono {
  const app = new Hono();

  app.get('/me', async (c) => {
    const auth = await authFn(c.req.raw);
    if (!auth) return c.json({ error: 'authentication required' }, 401);
    return c.json(await permissions.permissionContextForUser(auth.user.id, auth.groups));
  });

  app.get('/user/:id', async (c) => {
    const auth = await authFn(c.req.raw);
    if (!auth) return c.json({ error: 'authentication required' }, 401);
    if (auth.user.type !== 'superuser') {
      return c.json({ error: 'superuser required' }, 403);
    }
    return c.json(await permissions.permissionContextForUser(c.req.param('id')));
  });

  return app;
}
