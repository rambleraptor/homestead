/**
 * Apply app-declared schemas, permissions baseline, and data migrations to
 * `myhomestead/homestead` on boot. Idempotent.
 */

import { BUILTIN_RESOURCE_DEFS } from '@rambleraptor/homestead-core/resources/builtins';
import { PERMISSION_RESOURCE_DEFS } from '@rambleraptor/homestead-core/permissions/resources';
import { seedPermissions } from '@rambleraptor/homestead-core/permissions/seed';
import {
  householdApps,
  householdCollections,
} from '@rambleraptor/homestead-core/permissions/household';
import { sweepStaleOperations } from '@rambleraptor/homestead-core/server/operations';
import type { AdapterPermissions } from './adapter/permissions';
import type { AdapterRegistry } from './adapter/registry';
import { syncSchemasToMyHomestead } from './adapter/schema';
import {
  getAllApps,
  getAllMigrations,
  getAllResourceDefs,
  oauthConfig,
} from './app-registry';
import type { MyHomesteadBackend } from './backend/process';
import { mintAdminToken } from './bootstrap';
import { createLogger } from './log';
import { runMigrations } from './migrations';
import { encryptionEnabled } from './security/crypto';

const log = createLogger('schema-sync');

export async function syncSchema(
  backend: MyHomesteadBackend,
  registry: AdapterRegistry,
  permissions: AdapterPermissions,
  aepbaseUrl: string,
): Promise<void> {
  const admin = mintAdminToken(backend);
  const token = admin.token;

  try {
    // 1. Sync all collection schemas + Permissions v2 policies + `users` extension + groups.
    let resourcesSynced = false;
    try {
      const result = await syncSchemasToMyHomestead(backend, registry);
      if (!result.created.length && !result.updated.length) {
        log.child('resources').info('schema already in sync', {
          definitions: result.unchanged.length,
        });
      }
      resourcesSynced = true;
    } catch (error) {
      log.child('resources').error('schema sync failed', { err: error });
    }

    // 2. Sync external OAuth2 providers (if configured in `homestead.config.ts`) into `myhomestead`.
    const oauth = oauthConfig();
    if (oauth?.providers?.length) {
      for (const provider of oauth.providers) {
        try {
          await backend.json('/v1/auth/oauth/providers', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: provider.name,
              kind:
                provider.name === 'google' || provider.name === 'github'
                  ? provider.name
                  : 'oidc',
              display_name: provider.displayName,
              client_id: provider.clientId,
              client_secret: provider.clientSecret,
              auth_url: provider.authUrl,
              token_url: provider.tokenUrl,
              userinfo_url: provider.userInfoUrl,
              scopes: provider.scopes,
              enabled: true,
            }),
          });
        } catch (error) {
          log.child('oauth').warn('failed to sync oauth provider', {
            provider: provider.name,
            err: error,
          });
        }
      }
    }

    // 3. Run data migrations once the collections exist.
    if (resourcesSynced) {
      try {
        await runMigrations(backend, { token, migrations: getAllMigrations() });
      } catch (error) {
        log.child('migrations').error('migration pass failed', { err: error });
      }
    }

    // 4. Seed the permissions baseline (`roles` + built-in `groups` role bindings).
    const defs = [
      ...BUILTIN_RESOURCE_DEFS,
      ...PERMISSION_RESOURCE_DEFS,
      ...getAllResourceDefs(),
    ];
    try {
      const seeded = await seedPermissions(
        aepbaseUrl,
        token,
        undefined,
        householdCollections(defs),
        householdApps(getAllApps()),
      );
      if (seeded.rolesSeeded || seeded.groupsSeeded || seeded.rolesReconciled.length) {
        log.child('permissions').info('seeded baseline', {
          roles: seeded.rolesSeeded,
          groups: seeded.groupsSeeded,
          reconciled: seeded.rolesReconciled,
        });
      }
    } catch (error) {
      log.child('permissions').error('baseline seed failed', { err: error });
    }

    // 5. Sweep stale operations left behind by an earlier restart.
    try {
      const swept = await sweepStaleOperations({ aepbaseUrl, token });
      if (swept > 0) {
        log.child('operations').info('marked interrupted operation(s) as failed', {
          count: swept,
        });
      }
    } catch (error) {
      log.child('operations').error('stale-operation sweep failed', { err: error });
    }

    // 6. Warm the synchronous household directory & secrets caches, and
    //    reconcile `access-grants` into native `myhomestead` `/v1/grants`.
    await permissions.loadGroupRoles();
    await permissions.refreshHouseholdCache();
    await permissions.refreshSecretsCache();
    await permissions.reconcileNativeGrants();

    // 7. Warn if any encrypted/secret fields are declared without a master key.
    if (!encryptionEnabled()) {
      const keyless: string[] = [];
      for (const reg of registry.all()) {
        for (const f of reg.encryptedFields) keyless.push(`${reg.def.singular}.${f}`);
        for (const f of reg.secretFields.keys()) keyless.push(`${reg.def.singular}.${f}`);
      }
      if (keyless.length > 0) {
        log.child('encryption').warn(
          `no master key configured; writes to encrypted/secret fields (${keyless.join(', ')}) will be refused`,
        );
      }
    }
  } finally {
    admin.revoke();
  }
}
