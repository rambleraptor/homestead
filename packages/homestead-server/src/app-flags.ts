/**
 * Read a household app flag server-side from `myhomestead/homestead`.
 */

import { fieldName } from '@rambleraptor/homestead-core/settings/flags';
import { APP_FLAGS } from '@rambleraptor/homestead-core/app-flags/sync';
import type { AppFlagValue } from '@rambleraptor/homestead-core/apps/types';
import type { MyHomesteadBackend } from './backend/process';

export async function readAppFlag(
  backend: MyHomesteadBackend,
  appId: string,
  key: string,
): Promise<AppFlagValue | undefined> {
  try {
    const res = await backend.rawFetch(`/v1/${APP_FLAGS}?max_page_size=1`);
    if (!res.ok) return undefined;
    const data = (await res.json()) as { results?: Array<Record<string, unknown>> };
    const value = data.results?.[0]?.[fieldName(appId, key)];
    if (value === undefined || value === null || value === '') return undefined;
    return value as AppFlagValue;
  } catch {
    return undefined;
  }
}
