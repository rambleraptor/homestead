/**
 * First-party session auth routes backed directly by `myhomestead/homestead` Auth v2:
 * `POST /api/auth/{login,refresh,logout,change-password,logout-all}`.
 */

import { Hono } from 'hono';
import type { MyHomesteadAdapter } from '../adapter/gateway';
import { mapBackendUser } from '../adapter/permissions';
import type { MyHomesteadBackend } from '../backend/process';
import { mintTokenForUser } from '../bootstrap';
import { validatePassword } from '../security/password';

const SESSION_EXPIRES_IN_SECONDS = 86_400; // 24h hint for SPA refresh scheduling

function extractBearerToken(req: Request): string {
  const header = req.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1]!.trim() : '';
}

export function makeAuthRoutes(
  backend: MyHomesteadBackend,
  adapter: MyHomesteadAdapter,
): Hono {
  const app = new Hono();

  app.post('/login', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      email?: string;
      password?: string;
    } | null;
    const email = body?.email?.trim();
    const password = body?.password;
    if (!email || !password) {
      return c.json({ error: 'email and password are required' }, 400);
    }

    const res = await backend.rawFetch('/v1/auth:signInWithPassword', {
      method: 'POST',
      token: '',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) {
      return c.json({ error: 'invalid email or password' }, 401);
    }
    const data = (await res.json()) as {
      token: string;
      expire_time?: string;
      user?: Record<string, unknown>;
    };
    const user = data.user ? mapBackendUser(data.user) : undefined;
    return c.json({
      access_token: data.token,
      // `myhomestead` session tokens carry sliding expiry; echo as refresh handle
      // so the SPA's refresh flow stays compatible without a duplicate token table.
      refresh_token: data.token,
      expires_in: SESSION_EXPIRES_IN_SECONDS,
      user: user
        ? {
            id: user.id,
            email: user.email,
            display_name: user.display_name,
            type: user.type,
          }
        : undefined,
    });
  });

  app.post('/refresh', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { refresh_token?: string } | null;
    const refreshToken = body?.refresh_token;
    if (!refreshToken) {
      return c.json({ error: 'refresh_token is required' }, 400);
    }
    const caller = await adapter.authenticateToken(refreshToken);
    if (!caller) {
      return c.json({ error: 'invalid or expired refresh token' }, 401);
    }
    return c.json({
      access_token: refreshToken,
      refresh_token: refreshToken,
      expires_in: SESSION_EXPIRES_IN_SECONDS,
    });
  });

  app.post('/logout', async (c) => {
    const token = extractBearerToken(c.req.raw);
    if (token) {
      await backend.rawFetch('/v1/auth:signOut', {
        method: 'POST',
        token,
      });
    }
    return c.json({});
  });

  app.post('/change-password', async (c) => {
    const token = extractBearerToken(c.req.raw);
    const caller = await adapter.authenticateToken(token);
    if (!caller) return c.json({ error: 'authentication required' }, 401);

    const body = (await c.req.json().catch(() => null)) as {
      current_password?: string;
      new_password?: string;
    } | null;
    const currentPassword = body?.current_password;
    const newPassword = body?.new_password;
    if (!currentPassword || !newPassword) {
      return c.json({ error: 'current_password and new_password are required' }, 400);
    }
    const check = validatePassword(newPassword);
    if (!check.ok) return c.json({ error: check.error }, 400);
    if (newPassword === currentPassword) {
      return c.json({ error: 'new password must be different from the current password' }, 400);
    }

    const res = await backend.rawFetch('/v1/auth:changePassword', {
      method: 'POST',
      token,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        current_password: currentPassword,
        new_password: check.password,
        revoke_other_sessions: true,
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      return c.json(
        { error: res.status === 401 ? 'current password is incorrect' : detail || 'password change failed' },
        res.status === 401 ? 401 : 400,
      );
    }

    // Re-authenticate with the new password so the active tab gets a fresh token.
    const signIn = await backend.rawFetch('/v1/auth:signInWithPassword', {
      method: 'POST',
      token: '',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: caller.user.email, password: check.password }),
    });
    if (signIn.ok) {
      const fresh = (await signIn.json()) as { token: string };
      return c.json({
        access_token: fresh.token,
        refresh_token: fresh.token,
        expires_in: SESSION_EXPIRES_IN_SECONDS,
      });
    }
    return c.json({
      access_token: token,
      refresh_token: token,
      expires_in: SESSION_EXPIRES_IN_SECONDS,
    });
  });

  app.post('/logout-all', async (c) => {
    const token = extractBearerToken(c.req.raw);
    const caller = await adapter.authenticateToken(token);
    if (!caller) return c.json({ error: 'authentication required' }, 401);

    await backend.rawFetch(`/v1/users/${encodeURIComponent(caller.user.id)}:revokeSessions`, {
      method: 'POST',
      token,
    });
    const fresh = await mintTokenForUser(backend, caller.user.id);
    return c.json({
      access_token: fresh.token,
      refresh_token: fresh.token,
      expires_in: SESSION_EXPIRES_IN_SECONDS,
    });
  });

  return app;
}
