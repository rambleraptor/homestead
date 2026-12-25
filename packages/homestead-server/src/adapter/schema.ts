/**
 * Translates `rambleraptor/homestead` `ResourceDefinition`s (plus dynamic
 * `app-flags`, `user-preference`, and internal platform collections) into
 * `myhomestead/homestead` collection schemas + Permissions v2 CEL policies,
 * and syncs them idempotently via `/v1/types`.
 */

import type { FieldDef, ResourceDefinition } from '@rambleraptor/homestead-core/resources/types';
import type { MyHomesteadBackend } from '../backend/process';
import { createLogger } from '../log';
import { toBackendFieldName } from './fields';
import {
  META_COLLECTION,
  MIGRATIONS_COLLECTION,
  type AdapterRegistry,
  type RegisteredResource,
  shouldJsonEncodeField,
} from './registry';

const log = createLogger('myhomestead-schema');

export interface MyHomesteadFieldSchema {
  name: string;
  kind: 'string' | 'enum' | 'number' | 'bool' | 'timestamp' | 'money' | 'reference' | 'array' | 'object';
  required?: boolean;
  description?: string;
  searchable?: boolean;
  values?: string[];
  collection?: string;
  of?: Omit<MyHomesteadFieldSchema, 'name' | 'required' | 'description' | 'searchable'>;
  fields?: MyHomesteadFieldSchema[];
}

export interface MyHomesteadVerbPolicy {
  allow?: string;
  deny?: string;
  require_proposal?: string;
}

export interface MyHomesteadFieldPolicy {
  read?: string;
  write?: string;
  require_proposal?: string;
}

export interface MyHomesteadCollectionPolicy {
  default_posture?: 'owner_and_grants' | 'admin_only' | 'authenticated_read' | 'custom';
  read?: MyHomesteadVerbPolicy;
  create?: MyHomesteadVerbPolicy;
  update?: MyHomesteadVerbPolicy;
  delete?: MyHomesteadVerbPolicy;
  fields?: Record<string, MyHomesteadFieldPolicy>;
}

export interface MyHomesteadCollectionSpec {
  name: string;
  parent?: string;
  type_name?: string;
  description?: string;
  fields: MyHomesteadFieldSchema[];
  policy?: MyHomesteadCollectionPolicy | null;
}

/** Built-in groups provisioned in `myhomestead` to back household roles & access. */
export const HOUSEHOLD_GROUP_ID = 'household';
export const ADMINS_GROUP_ID = 'admins';
export const MEMBERS_GROUP_ID = 'members';
export const GUESTS_GROUP_ID = 'guests';

/** Convert a `rambleraptor` `FieldDef` to a `myhomestead` `FieldSchema`. */
export function translateFieldDef(name: string, field: FieldDef): MyHomesteadFieldSchema {
  const backendName = toBackendFieldName(name);
  const base: Pick<MyHomesteadFieldSchema, 'name' | 'required' | 'description' | 'searchable'> = {
    name: backendName,
    required: false, // Validation enforced by adapter/hooks to preserve legacy optional/default behavior
    description: field.description || '',
  };

  if (field.encrypted || field.secret) {
    return { ...base, kind: 'string', searchable: false };
  }
  if (shouldJsonEncodeField(field)) {
    return {
      ...base,
      kind: 'string',
      searchable: field.type === 'file' ? false : undefined,
    };
  }

  switch (field.type) {
    case 'string': {
      const enumValues = Array.isArray(field.enum)
        ? field.enum.filter((v): v is string => typeof v === 'string' && v !== '')
        : [];
      if (enumValues.length > 0) {
        return { ...base, kind: 'enum', values: enumValues };
      }
      return { ...base, kind: 'string' };
    }
    case 'number':
    case 'integer':
      return { ...base, kind: 'number' };
    case 'boolean':
      return { ...base, kind: 'bool' };
    case 'array': {
      const itemType = field.items?.type;
      const ofKind =
        itemType === 'number' || itemType === 'integer'
          ? 'number'
          : itemType === 'boolean'
            ? 'bool'
            : 'string';
      return { ...base, kind: 'array', of: { kind: ofKind } };
    }
    default:
      return { ...base, kind: 'string' };
  }
}

/**
 * Derive a `myhomestead` Permissions v2 `CollectionPolicy` from a
 * `rambleraptor` `ResourceDefinition`'s `access`, `superuser_write`, `parents`,
 * `independent_access`, and `secret` / `system` fields.
 */
export function buildCollectionPolicy(reg: RegisteredResource): MyHomesteadCollectionPolicy {
  const { def } = reg;
  const fieldsPolicy: Record<string, MyHomesteadFieldPolicy> = {};

  for (const fieldName of reg.secretFields.keys()) {
    fieldsPolicy[toBackendFieldName(fieldName)] = {
      read: 'actor.is_superuser || in_group(actor, "groups/admins") || is_owner(actor, record)',
    };
  }
  for (const fieldName of reg.systemFields) {
    const key = toBackendFieldName(fieldName);
    fieldsPolicy[key] = {
      ...(fieldsPolicy[key] ?? {}),
      write: 'actor.is_superuser || in_group(actor, "groups/admins")',
    };
  }

  const adminExpr = 'actor.is_superuser || in_group(actor, "groups/admins")';
  const householdExpr = `in_group(actor, "groups/${HOUSEHOLD_GROUP_ID}")`;
  const hasFields = Object.keys(fieldsPolicy).length > 0;
  const withFields = (p: MyHomesteadCollectionPolicy): MyHomesteadCollectionPolicy =>
    hasFields ? { ...p, fields: fieldsPolicy } : p;

  // 1. Superuser-only collections (credentials, mcp-servers, mcp-calls, eval-cases).
  if (def.access?.model === 'superusers') {
    return withFields({
      default_posture: 'admin_only',
      read: { allow: `${adminExpr} || has_grant(actor, record, "read")` },
      create: { allow: adminExpr },
      update: { allow: adminExpr },
      delete: { allow: adminExpr },
    });
  }

  // 2. User-parented collections (`users/{id}/...`): private to that user + admins + grants.
  if (def.parents?.[0] === 'user') {
    return withFields({
      default_posture: 'owner_and_grants',
      read: {
        allow: `record.parent == actor.path || is_owner(actor, record) || ${adminExpr} || has_grant(actor, record, "read")`,
      },
      create: {
        allow: `parent.path == actor.path || ${adminExpr} || has_grant(actor, next, "create")`,
      },
      update: {
        allow: `record.parent == actor.path || is_owner(actor, record) || ${adminExpr} || has_grant(actor, record, "update")`,
      },
      delete: {
        allow: `record.parent == actor.path || is_owner(actor, record) || ${adminExpr} || has_grant(actor, record, "delete")`,
      },
    });
  }

  // 3. Superuser-write collections (readable by household, writable only by admins/superusers).
  if (def.superuser_write) {
    return withFields({
      default_posture: 'owner_and_grants',
      read: {
        allow: `${adminExpr} || ${householdExpr} || is_owner(actor, record) || has_grant(actor, record, "read")`,
      },
      create: { allow: adminExpr },
      update: { allow: adminExpr },
      delete: { allow: adminExpr },
    });
  }

  // 4. Per-record visibility collections (e.g. `bookmarks`: household vs private).
  if (def.access?.model === 'per-record') {
    const field = toBackendFieldName(def.access.field);
    const shared = JSON.stringify(def.access.sharedValue);
    return withFields({
      default_posture: 'owner_and_grants',
      read: {
        allow: `${adminExpr} || is_owner(actor, record) || has_grant(actor, record, "read") || (record.${field} == ${shared} && ${householdExpr})`,
      },
      create: {
        allow: `${adminExpr} || ${householdExpr} || is_owner(actor, next) || has_grant(actor, next, "create")`,
      },
      update: {
        allow: `${adminExpr} || is_owner(actor, record) || has_grant(actor, record, "update") || (record.${field} == ${shared} && ${householdExpr})`,
      },
      delete: {
        allow: `${adminExpr} || is_owner(actor, record) || has_grant(actor, record, "delete") || (record.${field} == ${shared} && ${householdExpr})`,
      },
    });
  }

  // 5. Private collections (owner + explicit grants + admins).
  if (def.access?.model === 'private') {
    return withFields({
      default_posture: 'owner_and_grants',
      read: {
        allow: `${adminExpr} || is_owner(actor, record) || has_grant(actor, record, "read")`,
      },
      create: {
        allow: `${adminExpr} || ${householdExpr} || is_owner(actor, next) || has_grant(actor, next, "create")`,
      },
      update: {
        allow: `${adminExpr} || is_owner(actor, record) || has_grant(actor, record, "update")`,
      },
      delete: {
        allow: `${adminExpr} || is_owner(actor, record) || has_grant(actor, record, "delete")`,
      },
    });
  }

  // 6. Nested collections (non-user parent) inherit parent access unless `independent_access`.
  if (reg.backendParentKey && !def.independent_access) {
    return withFields({
      default_posture: 'owner_and_grants',
      read: {
        allow: `${adminExpr} || is_owner(actor, parent) || is_owner(actor, record) || has_grant(actor, record, "read")`,
      },
      create: {
        allow: `${adminExpr} || is_owner(actor, parent) || ${householdExpr} || has_grant(actor, next, "create")`,
      },
      update: {
        allow: `${adminExpr} || is_owner(actor, parent) || is_owner(actor, record) || has_grant(actor, record, "update")`,
      },
      delete: {
        allow: `${adminExpr} || is_owner(actor, parent) || is_owner(actor, record) || has_grant(actor, record, "delete")`,
      },
    });
  }

  // 7. Default: household-shared collections (`owner: "household"` ≡ `groups/household`).
  return withFields({
    default_posture: 'owner_and_grants',
    read: {
      allow: `${adminExpr} || is_owner(actor, record) || has_grant(actor, record, "read")`,
    },
    create: {
      allow: `${adminExpr} || ${householdExpr} || is_owner(actor, next) || has_grant(actor, next, "create")`,
    },
    update: {
      allow: `${adminExpr} || is_owner(actor, record) || has_grant(actor, record, "update")`,
    },
    delete: {
      allow: `${adminExpr} || is_owner(actor, record) || has_grant(actor, record, "delete")`,
    },
  });
}

/** Build the full `myhomestead` `CollectionSpec` for a registered resource. */
export function toMyHomesteadSpec(reg: RegisteredResource): MyHomesteadCollectionSpec {
  const fields: MyHomesteadFieldSchema[] = [];
  for (const [name, def] of Object.entries(reg.def.fields)) {
    fields.push(translateFieldDef(name, def));
  }
  for (const textField of reg.aiTextFields) {
    fields.push({
      name: textField,
      kind: 'string',
      required: false,
      description: 'Extracted text for full-text and semantic search',
    });
  }
  const spec: MyHomesteadCollectionSpec = {
    name: reg.backendCollectionKey,
    ...(reg.backendParentKey ? { parent: reg.backendParentKey } : {}),
    type_name: reg.def.singular,
    description: reg.def.description || '',
    fields,
    policy: buildCollectionPolicy(reg),
  };
  return spec;
}

/** Internal platform collections stored in `myhomestead` (replacing local SQLite tables). */
function internalPlatformSpecs(): MyHomesteadCollectionSpec[] {
  const adminOnly: MyHomesteadCollectionPolicy = {
    default_posture: 'admin_only',
    read: { allow: 'actor.is_superuser || in_group(actor, "groups/admins")' },
    create: { allow: 'actor.is_superuser || in_group(actor, "groups/admins")' },
    update: { allow: 'actor.is_superuser || in_group(actor, "groups/admins")' },
    delete: { allow: 'actor.is_superuser || in_group(actor, "groups/admins")' },
  };
  return [
    {
      name: META_COLLECTION,
      type_name: 'homestead-meta',
      description: 'Internal Homestead layer metadata (setup state, group role bindings).',
      fields: [
        { name: 'value', kind: 'string', required: false, description: 'JSON or string value' },
      ],
      policy: adminOnly,
    },
    {
      name: MIGRATIONS_COLLECTION,
      type_name: 'homestead-migration',
      description: 'Ledger of applied Homestead app data migrations.',
      fields: [
        { name: 'app_id', kind: 'string' },
        { name: 'title', kind: 'string' },
        { name: 'destructive', kind: 'bool' },
        { name: 'status', kind: 'string' },
        { name: 'applied_at', kind: 'string' },
        { name: 'result', kind: 'string' },
        { name: 'error', kind: 'string' },
        { name: 'logs', kind: 'string' },
      ],
      policy: adminOnly,
    },
  ];
}

/**
 * Extend built-in `users` collection in `myhomestead` with `type` (`superuser` |
 * `regular`) and household-aware read/admin policies.
 */
async function syncUsersCollection(backend: MyHomesteadBackend): Promise<void> {
  const existing = await backend.json<MyHomesteadCollectionSpec>('/v1/types/users');
  const fields = [...(existing.fields ?? [])];
  if (!fields.some((f) => f.name === 'type')) {
    fields.push({
      name: 'type',
      kind: 'string',
      required: false,
      description: 'Account type: superuser or regular',
    });
  }
  const adminExpr = 'actor.is_superuser || in_group(actor, "groups/admins")';
  const patch: Partial<MyHomesteadCollectionSpec> = {
    fields,
    policy: {
      default_posture: 'owner_and_grants',
      read: {
        allow: `actor.path == record.path || ${adminExpr} || in_group(actor, "groups/${HOUSEHOLD_GROUP_ID}") || has_grant(actor, record, "read")`,
      },
      create: { allow: adminExpr },
      update: { allow: `actor.path == record.path || ${adminExpr}` },
      delete: { allow: adminExpr },
      fields: {
        email_verified: { write: adminExpr },
        disabled: { write: adminExpr },
        type: { write: adminExpr },
      },
    },
  };
  await backend.json('/v1/types/users', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

/** Ensure built-in household groups exist in `myhomestead` (`/v1/groups`). */
export async function ensureBackendGroups(backend: MyHomesteadBackend): Promise<void> {
  const existing = await backend.json<{ results?: Array<{ id: string }> }>('/v1/groups');
  const ids = new Set((existing.results ?? []).map((g) => g.id));
  const required = [
    {
      id: HOUSEHOLD_GROUP_ID,
      display_name: 'Household',
      description: 'All household admins and members (owns household-shared data).',
    },
    {
      id: MEMBERS_GROUP_ID,
      display_name: 'Members',
      description: 'Read and write household data (via the Member role).',
    },
    {
      id: GUESTS_GROUP_ID,
      display_name: 'Guests',
      description: 'No access until an admin grants some (via the Guest role).',
    },
  ];
  for (const grp of required) {
    if (ids.has(grp.id)) continue;
    const res = await backend.rawFetch('/v1/groups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(grp),
    });
    if (!res.ok && res.status !== 409) {
      throw new Error(`failed to seed group ${grp.id}: ${res.status} ${await res.text()}`);
    }
  }
}

/**
 * Sync all registered schemas (internal platform collections, `users` extension,
 * built-in groups, and every app/core resource) into `myhomestead`.
 */
export async function syncSchemasToMyHomestead(
  backend: MyHomesteadBackend,
  registry: AdapterRegistry,
): Promise<{ created: string[]; updated: string[]; unchanged: string[] }> {
  await syncUsersCollection(backend);
  await ensureBackendGroups(backend);

  const existingList = await backend.json<{ results?: MyHomesteadCollectionSpec[] }>('/v1/types');
  const existingByName = new Map<string, MyHomesteadCollectionSpec>(
    (existingList.results ?? []).map((c) => [c.name, c]),
  );

  const specs: MyHomesteadCollectionSpec[] = [
    ...internalPlatformSpecs(),
    ...registry.all().map((reg) => toMyHomesteadSpec(reg)),
  ];

  const created: string[] = [];
  const updated: string[] = [];
  const unchanged: string[] = [];

  for (const spec of specs) {
    const prev = existingByName.get(spec.name);
    if (!prev) {
      await backend.json('/v1/types', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(spec),
      });
      created.push(spec.name);
      continue;
    }

    if (specsEquivalent(prev, spec)) {
      unchanged.push(spec.name);
      continue;
    }

    const { name: _name, parent: _parent, ...patch } = spec;
    const encoded = spec.name
      .split('/')
      .map(encodeURIComponent)
      .join('/');
    await backend.json(`/v1/types/${encoded}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    updated.push(spec.name);
  }

  if (created.length || updated.length) {
    log.info('synced schemas to myhomestead', {
      created: created.length,
      updated: updated.length,
      unchanged: unchanged.length,
    });
  }
  return { created, updated, unchanged };
}

function specsEquivalent(a: MyHomesteadCollectionSpec, b: MyHomesteadCollectionSpec): boolean {
  const normFields = (fs: MyHomesteadFieldSchema[]) =>
    fs.map((f) => ({
      name: f.name,
      kind: f.kind,
      required: Boolean(f.required),
      searchable: f.searchable ?? null,
      values: f.values ?? null,
      of: f.of ?? null,
    }));
  return (
    JSON.stringify(normFields(a.fields ?? [])) === JSON.stringify(normFields(b.fields ?? [])) &&
    JSON.stringify(a.policy ?? null) === JSON.stringify(b.policy ?? null) &&
    (a.description ?? '') === (b.description ?? '')
  );
}

import {
  buildResourceSchema as buildAppFlagsJsonSchema,
  type AppFlagDefs,
} from '@rambleraptor/homestead-core/settings/flags';
import {
  buildSchemaProperties as buildUserSettingSchemaProperties,
  type UserSettingDefs,
} from '@rambleraptor/homestead-core/user-settings/settings';

const USER_PREFERENCE_STATIC_FIELDS: Record<string, FieldDef> = {
  map_provider: {
    type: 'string',
    description: 'Legacy field. Replaced by people__map_provider.',
  },
  dashboard_widget_order: {
    type: 'string',
    description:
      "JSON-encoded array of dashboard widget ids in the user's preferred display order. Widgets not listed fall back to their app-declared order.",
  },
  dashboard_hidden_widgets: {
    type: 'string',
    description: 'JSON-encoded array of dashboard widget ids the user has hidden.',
  },
  sidebar_pinned_apps: {
    type: 'string',
    description:
      'JSON-encoded array of app ids the user has pinned to their sidebar over the household default.',
  },
  sidebar_unpinned_apps: {
    type: 'string',
    description:
      'JSON-encoded array of app ids the user has unpinned from their sidebar over the household default.',
  },
};

function jsonPropsToFieldDefs(
  props: Record<string, Record<string, unknown>>,
): Record<string, FieldDef> {
  const fields: Record<string, FieldDef> = {};
  for (const [name, prop] of Object.entries(props)) {
    const rawType = prop.type;
    const type: FieldDef['type'] =
      rawType === 'number'
        ? 'number'
        : rawType === 'integer'
          ? 'integer'
          : rawType === 'boolean'
            ? 'boolean'
            : 'string';
    fields[name] = {
      type,
      description: typeof prop.description === 'string' ? prop.description : undefined,
    };
  }
  return fields;
}

/**
 * Build a `ResourceDefinition` for the dynamic `app-flags` singleton from
 * declared app flags using `homestead-core`'s canonical schema builder.
 */
export function buildAppFlagsResourceDef(defs: AppFlagDefs): ResourceDefinition {
  const { properties } = buildAppFlagsJsonSchema(defs);
  return {
    singular: 'app-flag',
    plural: 'app-flags',
    description: 'Household-wide feature flags.',
    user_settable_create: true,
    superuser_write: true,
    fields: jsonPropsToFieldDefs(properties),
  };
}

/**
 * Build a `ResourceDefinition` for the dynamic `user-preference` resource from
 * declared user settings plus static dashboard/sidebar preference fields.
 */
export function buildUserSettingsResourceDef(defs: UserSettingDefs): ResourceDefinition {
  const dynamicProps = buildUserSettingSchemaProperties(defs);
  return {
    singular: 'user-preference',
    plural: 'preferences',
    description: 'Per-user application preferences.',
    user_settable_create: true,
    parents: ['user'],
    fields: {
      ...USER_PREFERENCE_STATIC_FIELDS,
      ...jsonPropsToFieldDefs(dynamicProps),
    },
  };
}
