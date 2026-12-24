/**
 * `/api/security/*` — read-only security posture for the superuser
 * "Homestead Information" page.
 */

import { Hono } from 'hono';
import { authenticate, type AuthResult } from '@rambleraptor/homestead-core/server/aepbase';
import { encryptionEnabled } from '../security/crypto';

export type AuthFn = (request: Request) => Promise<AuthResult | null>;

export function makeSecurityRoute(authFn: AuthFn = authenticate): Hono {
  const app = new Hono();

  app.get('/status', async (c) => {
    const auth = await authFn(c.req.raw);
    if (!auth) return c.json({ error: 'authentication required' }, 401);
    if (auth.user.type !== 'superuser') {
      return c.json({ error: 'superuser required' }, 403);
    }
    return c.json({ encryptionEnabled: encryptionEnabled() });
  });

  return app;
}
