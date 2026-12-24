/**
 * `bootHomestead()` — one test's world: a fresh copy of the `myhomestead`
 * template database served by an ephemeral `homestead` binary, our thin
 * server fetch handler over it, and the real SPA mounted in happy-dom.
 */

import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { createApp, type HomesteadApp } from '@rambleraptor/homestead-server/src/app';
import { authStore, refreshCurrentUser } from '@rambleraptor/homestead-core/api/aepbase';
import type { User } from '@rambleraptor/homestead-core/auth/types';
import { queryClient } from '@rambleraptor/homestead-core/api/queryClient';
import '@/apps/registry';
import { App } from '@/App';
import type { Driver } from '../driver/Driver';
import { vmDriver } from '../driver/vm-driver';
import { aiStubFetch } from '../../../tests/e2e/config/ai-stub';
import {
  inFlightRequests,
  installFetchShim,
  nativeFetch,
  onResponse,
  registerService,
  setActiveHandler,
} from './fetch-shim';
import { AI_STUB_ORIGIN, VM_ORIGIN } from './origin';
import { cancelQueryTimers, installQueryTimers } from './query-timers';
import { workerTemplate, type VmUser } from './template';

export interface Session {
  id: string;
  email: string;
  token: string;
}

export interface Harness {
  driver: Driver;
  app: HomesteadApp;
  admin: VmUser;
  member: VmUser;
  householdMember: VmUser & { name: string };
  loginAs(user: VmUser, opts?: { via?: 'session' | 'form' }): Promise<Session>;
  close(): Promise<void>;
}

export async function bootHomestead(): Promise<Harness> {
  installFetchShim();
  installQueryTimers();
  registerService(AI_STUB_ORIGIN, aiStubFetch);
  const template = await workerTemplate();

  const dataDir = await mkdtemp(join(tmpdir(), 'homestead-vm-test-'));
  const mhDataDir = join(dataDir, 'myhomestead', 'data');
  await mkdir(mhDataDir, { recursive: true });
  const dbPath = join(mhDataDir, 'homestead.db');
  await copyFile(template.dbPath, dbPath);

  const app = await createApp({
    dev: true,
    dataDir,
    origin: VM_ORIGIN,
    backend: {
      dbPath,
      superuserEmail: template.serviceEmail,
      superuserPassword: template.servicePassword,
      serviceToken: template.serviceToken,
      fetchImpl: nativeFetch,
    },
  });
  await app.permissions.loadGroupRoles();
  await app.permissions.refreshHouseholdCache();
  await app.permissions.refreshSecretsCache();
  setActiveHandler(app.fetch);
  await app.syncWorker.start?.(template.workerToken ?? undefined);

  document.body.innerHTML = '';
  let root: Root | null = null;

  async function load(path: string): Promise<void> {
    root?.unmount();
    queryClient.clear();
    window.history.replaceState({}, '', path);
    document.body.innerHTML = '<div id="root"></div>';
    root = createRoot(document.getElementById('root')!);
    root.render(createElement(BrowserRouter, null, createElement(App)));
  }

  const driver = vmDriver({ navigate: load, inFlight: inFlightRequests, onResponse });
  await load('/login');

  return {
    driver,
    app,
    admin: template.admin,
    member: template.member,
    householdMember: template.householdMember,
    async loginAs(user, { via = 'session' } = {}) {
      if (via === 'form') {
        await driver.getByLabel(/email/i).fill(user.email);
        await driver.getByLabel(/password/i).fill(user.password);
        await driver.getByRole('button', { name: /login|sign in/i }).click();
      } else {
        authStore.save(user.token, { id: user.id } as User);
        await refreshCurrentUser();
        await load('/dashboard');
      }
      await driver.expectURL(/\/dashboard$/);
      await driver.expect(driver.getByTestId('app-shell')).toBeVisible();
      return { id: user.id, email: user.email, token: authStore.token };
    },
    async close() {
      await driver.waitForNetworkIdle();
      root?.unmount();
      queryClient.clear();
      cancelQueryTimers();
      authStore.clear();
      window.localStorage.clear();
      document.body.innerHTML = '';
      await driver.waitForNetworkIdle();
      setActiveHandler(null);
      await app.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}
