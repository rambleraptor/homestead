/**
 * homestead-server — thin application layer + SPA host backed by
 * `myhomestead/homestead`.
 */

import { createApp } from './app';
import type { MyHomesteadBackend } from './backend/process';
import { listen } from './listen';
import { log } from './log';
import { isServerPath, type ServerOptions } from './options';
import { serveStatic } from './static';

export interface RunningServer {
  publicPort: number;
  backend: MyHomesteadBackend;
  stop: () => Promise<void>;
}

export async function startServer(opts: ServerOptions): Promise<RunningServer> {
  const app = await createApp({
    dev: opts.dev,
    dataDir: opts.dataDir,
    spa: opts.spa,
    origin: `http://127.0.0.1:${opts.publicPort}`,
  });
  const { backend, registry, permissions, engineBase, spa, rewriteIndex, setupState } = app;

  let stopPublic: () => Promise<void> | void;
  if (opts.dev) {
    const { startDevServer } = await import('./dev-vite');
    const dev = await startDevServer({
      port: opts.publicPort,
      fetch: app.fetch,
      rewriteIndex,
    });
    stopPublic = dev.stop;
  } else {
    const server = await listen({
      port: opts.publicPort,
      fetch: (req) => {
        const path = new URL(req.url).pathname;
        if (isServerPath(path)) return app.fetch(req);
        return serveStatic(spa!, path, rewriteIndex);
      },
    });
    stopPublic = server.stop;
  }

  // Apply app-declared schemas, policies, and migrations into `myhomestead`,
  // then start the push-sync Pull Worker, inbound pull scheduler, and crons.
  let cron: { stop: () => void } | null = null;
  let stopped = false;
  void (async () => {
    const { syncSchema } = await import('./schema-sync');
    try {
      await syncSchema(backend, registry, permissions, engineBase);
    } finally {
      if (!stopped) {
        await app.syncWorker.start?.();
        await app.syncPulls.start();
        const { startCronScheduler } = await import('./cron');
        const registryMod = await import('./app-registry');
        const { operationStore } = await import(
          '@rambleraptor/homestead-core/server/operations'
        );
        cron = startCronScheduler(
          backend,
          registryMod.getAllCronHooks(),
          operationStore,
        );
      }
    }
  })();

  log.info('listening', {
    port: opts.publicPort,
    mode: opts.dev ? 'dev (vite middleware)' : 'prod',
    backend: backend.url,
  });
  if (setupState === 'pending') {
    log.warn('no admin account yet — open the app to create one', {
      url: `http://localhost:${opts.publicPort}`,
    });
  }

  return {
    publicPort: opts.publicPort,
    backend,
    stop: async () => {
      stopped = true;
      cron?.stop();
      await stopPublic();
      await app.close();
    },
  };
}
