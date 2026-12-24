/**
 * First-visit setup: GET reports whether the instance still needs its admin
 * account; POST claims it (one-shot) by creating the first household admin user
 * in `myhomestead/homestead`.
 */

import { Hono } from 'hono';
import type { AdapterPermissions } from '../adapter/permissions';
import type { MyHomesteadBackend } from '../backend/process';
import { AlreadyClaimedError, claimSetup, needsSetup } from '../bootstrap';
import { validatePassword } from '../security/password';

const MAX_DISPLAY_NAME_LENGTH = 100;

export function makeSetupRoute(
  backend: MyHomesteadBackend,
  permissions: AdapterPermissions,
): Hono {
  const app = new Hono();

  app.get('/', async (c) => c.json({ needsSetup: await needsSetup(backend) }));

  app.post('/', async (c) => {
    if (!(await needsSetup(backend))) {
      return c.json({ error: 'instance is already set up' }, 409);
    }
    const body = (await c.req.json().catch(() => null)) as {
      email?: string;
      password?: string;
      display_name?: string;
    } | null;
    const email = body?.email?.trim();
    const password = body?.password;
    const displayName = body?.display_name?.trim();
    if (!email || !email.includes('@')) {
      return c.json({ error: 'a valid email is required' }, 400);
    }
    const check = validatePassword(password);
    if (!check.ok) {
      return c.json({ error: check.error }, 400);
    }
    if (displayName && displayName.length > MAX_DISPLAY_NAME_LENGTH) {
      return c.json(
        {
          error: `display name must be at most ${MAX_DISPLAY_NAME_LENGTH} characters`,
        },
        400,
      );
    }
    try {
      await claimSetup(backend, permissions, email, check.password, displayName);
    } catch (err) {
      if (err instanceof AlreadyClaimedError) {
        return c.json({ error: 'instance is already set up' }, 409);
      }
      throw err;
    }
    return c.json({ ok: true });
  });

  return app;
}
