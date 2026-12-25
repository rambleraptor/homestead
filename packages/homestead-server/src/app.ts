/**
 * The Homestead application layer as a fetch handler backed by
 * `myhomestead/homestead`.
 *
 * `startServer` (server.ts) binds it to a port, runs schema sync, starts
 * crons, and launches the `myhomestead` Pull Worker; the test harness
 * (`packages/homestead-test-harness`) calls `createApp()` directly against an
 * ephemeral `myhomestead` server.
 */

import { Hono } from 'hono';
import { MyHomesteadAdapter, makeAepGateway } from './adapter/gateway';
import { AdapterPermissions } from './adapter/permissions';
import { AdapterRegistry } from './adapter/registry';
import {
  buildAppFlagsResourceDef,
  buildUserSettingsResourceDef,
} from './adapter/schema';
import {
  connectMyHomestead,
  type BackendOptions,
  type MyHomesteadBackend,
} from './backend/process';
import { ensureSuperuser, mintAdminToken } from './bootstrap';
import type { ServerOptions } from './options';
import type { ChangeFeedTracker } from './routes/events';
import { diskSpaAssets, type IndexRewrite, type SpaAssets } from './static';
import type { SyncDispatcher } from './sync';
import type { PullScheduler } from './sync-pull';

export interface AppOptions extends Pick<ServerOptions, 'dev' | 'dataDir' | 'spa'> {
  /**
   * Origin same-box callers reach `/api/aep` at (`${origin}/api/aep`).
   */
  origin: string;
  /** Optional overrides for connecting to or spawning `myhomestead`. */
  backend?: Partial<BackendOptions>;
}

export interface HomesteadApp {
  /** Serves every server-owned path (see `isServerPath`), not the SPA. */
  fetch: (req: Request) => Response | Promise<Response>;
  /** Connection to (and optional supervisor of) the `myhomestead` BaaS server. */
  backend: MyHomesteadBackend;
  /** Thin `/api/aep` adapter over `myhomestead`. */
  adapter: MyHomesteadAdapter;
  /** Resource & field metadata registry synced into `myhomestead`. */
  registry: AdapterRegistry;
  /** Permissions / household / secrets bridge over `myhomestead`. */
  permissions: AdapterPermissions;
  /** Active `/api/events` SSE bridge subscriber tracker. */
  changeFeed: ChangeFeedTracker;
  /** Durable push-sync Pull Worker over `myhomestead` `after_*` hooks. */
  syncWorker: SyncDispatcher;
  /** Inbound pull-sync scheduler. */
  syncPulls: PullScheduler;
  /** `${origin}/api/aep` — what server helpers call. */
  engineBase: string;
  /** Static SPA assets in prod; null in dev (Vite serves the SPA). */
  spa: SpaAssets | null;
  rewriteIndex: IndexRewrite;
  setupState: 'pending' | 'claimed';
  /** Stops pull worker, pull scheduler, SSE streams, and managed `myhomestead` subprocess. */
  close: () => Promise<void>;
}

export async function createApp(opts: AppOptions): Promise<HomesteadApp> {
  const loopbackOrigin = opts.origin;
  const engineBase = `${loopbackOrigin}/api/aep`;

  process.env.AEPBASE_URL = process.env.AEPBASE_URL || engineBase;

  const registryMod = await import('./app-registry');

  const { setAiConfig, setEmbeddingConfig } = await import(
    '@rambleraptor/homestead-core/server/ai/config'
  );
  setAiConfig(registryMod.aiConfig());
  setEmbeddingConfig(registryMod.embeddingConfig());

  const { setEmailConfig } = await import(
    '@rambleraptor/homestead-core/server/email/config'
  );
  setEmailConfig(registryMod.emailConfig());

  // Connect to external `myhomestead` or spawn & supervise the local binary.
  const backend = await connectMyHomestead({
    dataDir: opts.dataDir,
    ...opts.backend,
  });

  // Build the unified resource metadata registry (built-ins + permissions + apps + dynamic flags/prefs).
  const { BUILTIN_RESOURCE_DEFS } = await import(
    '@rambleraptor/homestead-core/resources/builtins'
  );
  const { PERMISSION_RESOURCE_DEFS } = await import(
    '@rambleraptor/homestead-core/permissions/resources'
  );
  const resourceDefs = registryMod.getAllResourceDefs();
  const appFlagsDef = buildAppFlagsResourceDef(
    registryMod.getAllAppFlagDefs() as Parameters<typeof buildAppFlagsResourceDef>[0],
  );
  const userSettingsDef = buildUserSettingsResourceDef(
    registryMod.getAllUserSettingDefs() as Parameters<typeof buildUserSettingsResourceDef>[0],
  );
  const allDefs = [
    ...BUILTIN_RESOURCE_DEFS,
    ...PERMISSION_RESOURCE_DEFS,
    ...resourceDefs,
    appFlagsDef,
    userSettingsDef,
  ];
  const adapterRegistry = new AdapterRegistry(allDefs);
  const permissions = new AdapterPermissions(backend, adapterRegistry);
  const adapter = new MyHomesteadAdapter({
    backend,
    registry: adapterRegistry,
    permissions,
  });

  // Wire `homestead-core` server injection seams onto `myhomestead`.
  const {
    setCollectionAccessResolver,
    setRecordAccessResolver,
    setUserRecordAccessResolver,
  } = await import('@rambleraptor/homestead-core/server/collection-access');
  setCollectionAccessResolver((token) => permissions.collectionAccessForToken(token));
  setRecordAccessResolver(async (token, _resource, path, verb) => {
    const caller = await adapter.authenticateToken(token);
    if (!caller) return false;
    if (caller.isAdmin) return true;
    return permissions.explainRecordAccess(caller.principal, path, verb);
  });
  setUserRecordAccessResolver((userId, _resource, path, verb) =>
    permissions.explainRecordAccess(`users/${userId}`, path, verb),
  );

  const { setLinkResolver } = await import('@rambleraptor/homestead-core/server/links');
  setLinkResolver((singular) =>
    adapterRegistry.linksFor(singular).map((l) => ({
      name: l.name,
      to: l.targetSingular,
      many: l.direction === 'children' || l.direction === 'inbound' || l.isArray === true,
    })),
  );

  const { setHouseholdDirectory } = await import(
    '@rambleraptor/homestead-core/server/household'
  );
  setHouseholdDirectory(() => permissions.householdMembers());

  const { setSecretReader } = await import('@rambleraptor/homestead-core/server/secrets');
  setSecretReader((resource, path, field) => permissions.readSecret(resource, path, field));

  const { setSystemTokenIssuer } = await import(
    '@rambleraptor/homestead-core/server/system-token'
  );
  setSystemTokenIssuer(() => mintAdminToken(backend));

  const { mapBackendPathToPublic } = await import('./adapter/registry');
  const { setHybridSearch } = await import(
    '@rambleraptor/homestead-core/server/vectors/store'
  );
  setHybridSearch({
    async search({ token, query, collections, limit }) {
      const qs = new URLSearchParams({ q: query, max_page_size: String(limit) });
      if (collections?.length) {
        const byPlural = new Map(
          adapterRegistry.all().map((r) => [r.def.plural, r.backendCollectionKey]),
        );
        const backendColls = collections.map((c) => byPlural.get(c) ?? c);
        qs.set('collection', backendColls.join(','));
      }
      const res = await backend.rawFetch(`/v1/search?${qs.toString()}`, {
        method: 'GET',
        token,
      });
      if (!res.ok) return [];
      const data = (await res.json()) as {
        results?: Array<{
          collection?: string;
          path?: string;
          id?: string;
          title?: string;
          snippet?: string;
          score?: number;
        }>;
      };
      return (data.results ?? []).map((hit) => {
        const rawColl = String(hit.collection ?? '');
        const reg = adapterRegistry.getByBackendKey(rawColl);
        const publicPath =
          typeof hit.path === 'string' && hit.path
            ? mapBackendPathToPublic(hit.path)
            : undefined;
        return {
          collection: reg ? reg.def.plural : rawColl,
          ...(publicPath ? { path: publicPath } : {}),
          id: String(hit.id ?? ''),
          title: typeof hit.title === 'string' ? hit.title : undefined,
          snippet: String(hit.snippet ?? ''),
          score: typeof hit.score === 'number' ? hit.score : 0,
        };
      });
    },
  });

  // Validate sync declarations & create Pull Worker (push syncs) + pull scheduler.
  const { validateSyncResources } = await import(
    '@rambleraptor/homestead-core/resources/translate'
  );
  const resourceSyncs = registryMod.getAllResourceSyncs();
  validateSyncResources(
    [
      'user',
      'user-preference',
      'app-flag',
      ...BUILTIN_RESOURCE_DEFS.map((d) => d.singular),
      ...PERMISSION_RESOURCE_DEFS.map((d) => d.singular),
      ...resourceDefs.map((d) => d.singular),
    ],
    resourceSyncs,
    resourceDefs,
  );

  const { operationStore } = await import('@rambleraptor/homestead-core/server/operations');
  const { createSyncWorker } = await import('./sync');
  const { createPullScheduler } = await import('./sync-pull');
  const lookupWriteMeta = (p: string) => adapter.lookupRecentWrite(p);
  const syncPulls = createPullScheduler(
    backend,
    adapter,
    resourceSyncs,
    resourceDefs,
    operationStore,
  );
  const syncWorker = createSyncWorker(
    backend,
    adapterRegistry,
    resourceSyncs,
    operationStore,
    lookupWriteMeta,
    (ev) => syncPulls.dispatch(ev),
    () => permissions.reconcileNativeGrants(),
  );
  const { setPullTrigger } = await import('@rambleraptor/homestead-core/server/sync-pulls');
  setPullTrigger(syncPulls.trigger);

  const setupState = await ensureSuperuser(backend);

  // --- public HTTP app ---
  const { customMethodsResponse } = await import('./routes/custom-methods');
  const { chatRoute } = await import('./routes/chat');
  const { notificationsRoute } = await import('./routes/notifications');
  const { makePermissionsRoute } = await import('./routes/permissions');
  const { makeTokensRoute } = await import('./routes/tokens');
  const { makeSecurityRoute } = await import('./routes/security');
  const { makeHouseholdRoute } = await import('./routes/household');
  const { makeCredentialSlotsRoute } = await import('./routes/credential-slots');
  const { makeSetupRoute } = await import('./routes/setup');
  const { bulkImportTemplateRoute } = await import('./routes/bulk-import-template');
  const { makeAuthRoutes } = await import('./routes/auth');
  const { makeEventsRoute } = await import('./routes/events');
  const { makeHealthRoute } = await import('./routes/health');
  const { makeAppManifestRoute } = await import('./routes/app-manifest');
  const { findHomeScreenApp, injectHomeScreenHead } = await import(
    '@rambleraptor/homestead-core/shared/pwa/appManifest'
  );

  const spa = opts.dev ? null : (opts.spa ?? diskSpaAssets());
  const rewriteIndex = (html: string, path: string): string => {
    const app = findHomeScreenApp(registryMod.getAllApps(), path);
    return app ? injectHomeScreenHead(html, app) : html;
  };

  const proxyToBackend = async (req: Request, pathOverride?: string): Promise<Response> => {
    const url = new URL(req.url);
    const targetPath = (pathOverride ?? url.pathname) + url.search;
    const headers = new Headers(req.headers);
    headers.delete('host');
    const init: RequestInit & { duplex?: 'half' } = {
      method: req.method,
      headers,
      redirect: 'manual',
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      init.body = req.body;
      init.duplex = 'half';
    }
    return backend.rawFetch(targetPath, { ...init, token: '' });
  };

  const events = makeEventsRoute(
    backend,
    adapterRegistry,
    lookupWriteMeta,
    (actor) => permissions.displayNameForUser(actor),
  );

  const publicApp = new Hono();
  publicApp.use('*', async (c, next) => {
    await next();
    if (!c.res.headers.has('X-Content-Type-Options')) {
      c.res.headers.set('X-Content-Type-Options', 'nosniff');
    }
    if (!c.res.headers.has('X-Frame-Options')) {
      c.res.headers.set('X-Frame-Options', 'DENY');
    }
    if (!c.res.headers.has('Referrer-Policy')) {
      c.res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    }
  });
  publicApp.route('/health', makeHealthRoute(backend));
  publicApp.get('/api/app-version', (c) => c.json({ buildId: spa?.version() ?? '' }));
  publicApp.get('/api/custom-methods', () => customMethodsResponse());
  publicApp.route('/api/app-manifest', makeAppManifestRoute(() => registryMod.getAllApps()));
  publicApp.route('/api/bulk-import', bulkImportTemplateRoute);
  publicApp.route('/api/setup', makeSetupRoute(backend, permissions));
  publicApp.route('/api/auth', makeAuthRoutes(backend, adapter));
  publicApp.route('/api/notifications', notificationsRoute);
  const authenticateRequest = async (req: Request) => {
    const authHeader = req.headers.get('authorization') ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    const token = match ? match[1]!.trim() : '';
    if (!token) return null;
    const caller = await adapter.authenticateToken(token);
    if (!caller) return null;
    return { user: caller.user, groups: caller.groups };
  };
  publicApp.route('/api/permissions', makePermissionsRoute(permissions, authenticateRequest));
  const appLookup = (() => {
    const singularsByApp = new Map<string, string[]>();
    const collectApp = (a: {
      id: string;
      resources?: unknown;
      children?: Array<{ id: string; resources?: unknown; children?: unknown[] }>;
    }): string[] => {
      const raw = typeof a.resources === 'function' ? a.resources() : (a.resources ?? []);
      const own = Array.isArray(raw)
        ? raw
            .map((d: { singular?: unknown }) => (typeof d?.singular === 'string' ? d.singular : ''))
            .filter(Boolean)
        : [];
      const childSingulars: string[] = [];
      for (const child of a.children ?? []) {
        childSingulars.push(...collectApp(child as typeof a));
      }
      const all = [...new Set([...own, ...childSingulars])];
      singularsByApp.set(a.id, all);
      return all;
    };
    for (const a of registryMod.getAllApps()) {
      collectApp(a);
    }
    return {
      hasApp: (id: string) => singularsByApp.has(id),
      resourceSingularsForApp: (id: string) => singularsByApp.get(id) ?? [],
    };
  })();

  publicApp.route('/api/tokens', makeTokensRoute(backend, adapterRegistry, appLookup));
  publicApp.route('/api/security', makeSecurityRoute());
  publicApp.route('/api/household', makeHouseholdRoute());
  publicApp.route('/api/credential-slots', makeCredentialSlotsRoute());
  publicApp.route('/api/chat', chatRoute);
  publicApp.route('/api/events', events.app);
  publicApp.route('/api/aep', makeAepGateway(adapter));

  // Proxy `myhomestead`'s native OAuth 2.1, external OAuth2 callbacks, and MCP server.
  publicApp.all('/oauth/*', (c) => proxyToBackend(c.req.raw));
  publicApp.all('/.well-known/*', (c) => proxyToBackend(c.req.raw));
  publicApp.all('/mcp', (c) => proxyToBackend(c.req.raw));
  publicApp.all('/api/mcp', (c) => proxyToBackend(c.req.raw, '/mcp'));

  return {
    fetch: (req) => publicApp.fetch(req),
    backend,
    adapter,
    registry: adapterRegistry,
    permissions,
    changeFeed: events.tracker,
    syncWorker,
    syncPulls,
    engineBase,
    spa,
    rewriteIndex,
    setupState,
    close: async () => {
      events.tracker.closeAll();
      syncWorker.stop();
      syncPulls.stop();
      await backend.close();
    },
  };
}
