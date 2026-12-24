/**
 * Resource & collection metadata registry for the `myhomestead` thin adapter.
 *
 * Maps `rambleraptor/homestead`'s `ResourceDefinition[]` (plus dynamic
 * `app-flags` and `user-preference` schemas) onto `myhomestead/homestead`'s
 * native top-level & nested AEP-122 collections, and caches the per-field
 * metadata that the adapter layer enforces on top of `myhomestead`:
 *   - `encrypted` / `secret` fields
 *   - `file` fields (top-level and nested)
 *   - JSON-encoded fields (open objects, `variants` unions, arrays of objects/files)
 *   - `system`, `immutable`, `default`, `defaultFromFlag`, `stamp`, validation constraints
 *   - `reference` & parent/child link graph (for `?include=` and `onDelete`)
 */

import type { FieldDef, ReferenceOnDelete, ResourceDefinition } from '@rambleraptor/homestead-core/resources/types';
import { aiFileFields } from '@rambleraptor/homestead-core/resources/ai-fields';

/**
 * `operations` is reserved in `myhomestead` for built-in AEP-151 proposal LROs,
 * so `rambleraptor`'s operations log (crons, async custom methods, syncs) is
 * stored under `homestead-operations` and mapped transparently at `/api/aep/operations`.
 */
export const OPERATIONS_PUBLIC_PLURAL = 'operations';
export const OPERATIONS_BACKEND_COLLECTION = 'homestead-operations';

/**
 * `revisions` is reserved in `myhomestead` as a built-in subcollection segment,
 * so `recipes/{id}/revisions` is stored under `recipes/{id}/homestead-revisions`
 * and mapped transparently at `/api/aep/recipes/{id}/revisions`.
 */
export const REVISIONS_PUBLIC_PLURAL = 'revisions';
export const REVISIONS_BACKEND_COLLECTION = 'homestead-revisions';

/** Internal platform collections stored inside `myhomestead` (no local SQLite needed). */
export const META_COLLECTION = 'homestead-meta';
export const MIGRATIONS_COLLECTION = 'homestead-migrations';

/**
 * Collections that are backed directly by `myhomestead`'s native built-in APIs
 * rather than custom `/v1/types` schemas.
 */
export const NATIVE_BACKEND_PLURALS = new Set(['users', 'groups', 'group-memberships']);

/** Unused legacy builtins dropped during migration (avoids reserved `actions`). */
export const DROPPED_SINGULARS = new Set(['action', 'run']);

export interface InboundRef {
  fromSingular: string;
  fromCollectionKey: string;
  field: string;
  isArray: boolean;
  onDelete?: ReferenceOnDelete;
}

export interface LinkSpec {
  name: string;
  direction: 'outbound' | 'inbound' | 'parent' | 'children';
  targetSingular: string;
  targetCollectionKey: string;
  field?: string;
  isArray?: boolean;
}

export interface RegisteredResource {
  def: ResourceDefinition;
  /** Public AEP collection key using `rambleraptor` plurals, e.g. `gift-cards/transactions`. */
  publicCollectionKey: string;
  /** Backend `myhomestead` collection key (identical except `operations` → `homestead-operations`). */
  backendCollectionKey: string;
  /** Parent's backend collection key, if nested (e.g. `gift-cards`, `users`, `credit-cards/perks`). */
  backendParentKey: string | null;
  /** Top-level fields stored as JSON-encoded strings in `myhomestead`. */
  jsonEncodedFields: Set<string>;
  /** Top-level `encrypted: true` fields (not `secret`). */
  encryptedFields: Set<string>;
  /** Top-level `secret: true | { hint }` fields. */
  secretFields: Map<string, { hint?: number }>;
  /** Top-level `type: 'file'` fields. */
  topLevelFileFields: Set<string>;
  /** Top-level fields that hold nested files (array of file or object containing files). */
  nestedFileFields: Set<string>;
  /** Top-level `system: true` fields. */
  systemFields: Set<string>;
  /** Top-level `immutable: true` fields. */
  immutableFields: Set<string>;
  /** Synthesized `<field>_text` companion fields from `ai.extract_text` / `ai.embed`. */
  aiTextFields: Set<string>;
  /** Outbound references declared on top-level string / string[] fields. */
  outboundRefs: Array<{
    field: string;
    targetSingular: string;
    isArray: boolean;
    onDelete?: ReferenceOnDelete;
  }>;
}

/** True when `field` contains a `type: 'file'` anywhere inside it. */
export function containsFileField(field: FieldDef): boolean {
  if (field.type === 'file') return true;
  if (field.type === 'array' && field.items) return containsFileField(field.items);
  if (field.type === 'object' && field.properties) {
    return Object.values(field.properties).some(containsFileField);
  }
  return false;
}

/**
 * Decide whether a top-level `FieldDef` should be stored as a JSON-encoded
 * `string` in `myhomestead` (transparently serialized on write and parsed on
 * read by the adapter).
 *
 * `myhomestead` requires every `Kind::Object` to declare static non-empty
 * `fields` with strict validation, and does not have `oneOf` tagged unions or
 * embedded file descriptors. Storing `object`, `variants`, and arrays of
 * objects/files as JSON strings preserves 100% compatibility with every app's
 * existing data shapes while keeping scalar and string-array fields native for
 * CEL filtering, sorting, and FTS5/semantic search.
 */
export function shouldJsonEncodeField(field: FieldDef): boolean {
  if (field.encrypted || field.secret) return false;
  if (field.type === 'object') return true;
  if (field.type === 'file') return true;
  if (field.type === 'array') {
    const items = field.items;
    if (!items) return true;
    if (items.type === 'object' || items.type === 'array' || items.type === 'file') {
      return true;
    }
  }
  return false;
}

export class AdapterRegistry {
  private bySingular = new Map<string, RegisteredResource>();
  private byPublicKey = new Map<string, RegisteredResource>();
  private byBackendKey = new Map<string, RegisteredResource>();
  private inboundRefs = new Map<string, InboundRef[]>();
  private childResources = new Map<string, RegisteredResource[]>();
  private linksBySingular = new Map<string, LinkSpec[]>();
  private ordered: RegisteredResource[] = [];

  constructor(defs: ResourceDefinition[]) {
    this.rebuild(defs);
  }

  /** Replace the full resource registry (e.g., after dynamic app-flags/user-settings sync). */
  rebuild(defs: ResourceDefinition[]): void {
    this.bySingular.clear();
    this.byPublicKey.clear();
    this.byBackendKey.clear();
    this.inboundRefs.clear();
    this.childResources.clear();
    this.linksBySingular.clear();
    this.ordered = [];

    const filtered = defs.filter(
      (d) => !DROPPED_SINGULARS.has(d.singular) && !NATIVE_BACKEND_PLURALS.has(d.plural),
    );

    // Topo-sort so parents always precede children.
    const sorted = topoSortDefs(filtered);
    const bySingRaw = new Map(sorted.map((d) => [d.singular, d]));

    for (const def of sorted) {
      const parentSing = def.parents?.[0];
      let publicParentKey: string | null = null;
      let backendParentKey: string | null = null;
      if (parentSing) {
        if (parentSing === 'user') {
          publicParentKey = 'users';
          backendParentKey = 'users';
        } else {
          const parentReg = this.bySingular.get(parentSing);
          if (parentReg) {
            publicParentKey = parentReg.publicCollectionKey;
            backendParentKey = parentReg.backendCollectionKey;
          } else if (bySingRaw.has(parentSing)) {
            publicParentKey = bySingRaw.get(parentSing)!.plural;
            backendParentKey = mapPublicSegmentToBackend(publicParentKey);
          }
        }
      }

      const publicCollectionKey = publicParentKey
        ? `${publicParentKey}/${def.plural}`
        : def.plural;
      const backendLeaf = mapPublicSegmentToBackend(def.plural);
      const backendCollectionKey = backendParentKey
        ? `${backendParentKey}/${backendLeaf}`
        : backendLeaf;

      const jsonEncodedFields = new Set<string>();
      const encryptedFields = new Set<string>();
      const secretFields = new Map<string, { hint?: number }>();
      const topLevelFileFields = new Set<string>();
      const nestedFileFields = new Set<string>();
      const systemFields = new Set<string>();
      const immutableFields = new Set<string>();
      const aiTextFields = new Set<string>();
      const outboundRefs: RegisteredResource['outboundRefs'] = [];

      for (const [name, field] of Object.entries(def.fields)) {
        if (field.secret) {
          secretFields.set(name, typeof field.secret === 'object' ? field.secret : {});
        } else if (field.encrypted) {
          encryptedFields.add(name);
        } else if (shouldJsonEncodeField(field)) {
          jsonEncodedFields.add(name);
        }
        if (field.type === 'file') {
          topLevelFileFields.add(name);
        } else if (containsFileField(field)) {
          nestedFileFields.add(name);
        }
        if (field.system) systemFields.add(name);
        if (field.immutable) immutableFields.add(name);
        if (field.type === 'string' && field.reference) {
          outboundRefs.push({
            field: name,
            targetSingular: field.reference.resource,
            isArray: false,
            onDelete: field.reference.onDelete,
          });
        } else if (field.type === 'array' && field.items?.type === 'string' && field.items.reference) {
          outboundRefs.push({
            field: name,
            targetSingular: field.items.reference.resource,
            isArray: true,
            onDelete: field.items.reference.onDelete,
          });
        }
      }
      for (const [fieldName] of aiFileFields(def)) {
        aiTextFields.add(`${fieldName}_text`);
      }

      const reg: RegisteredResource = {
        def,
        publicCollectionKey,
        backendCollectionKey,
        backendParentKey,
        jsonEncodedFields,
        encryptedFields,
        secretFields,
        topLevelFileFields,
        nestedFileFields,
        systemFields,
        immutableFields,
        aiTextFields,
        outboundRefs,
      };
      this.bySingular.set(def.singular, reg);
      this.byPublicKey.set(publicCollectionKey, reg);
      this.byBackendKey.set(backendCollectionKey, reg);
      this.ordered.push(reg);

      if (parentSing) {
        const list = this.childResources.get(parentSing) ?? [];
        list.push(reg);
        this.childResources.set(parentSing, list);
      }
    }

    // Build inbound reference map & link graph for `?include=`.
    for (const reg of this.ordered) {
      for (const ref of reg.outboundRefs) {
        const list = this.inboundRefs.get(ref.targetSingular) ?? [];
        list.push({
          fromSingular: reg.def.singular,
          fromCollectionKey: reg.backendCollectionKey,
          field: ref.field,
          isArray: ref.isArray,
          onDelete: ref.onDelete,
        });
        this.inboundRefs.set(ref.targetSingular, list);
      }
    }

    for (const reg of this.ordered) {
      const links: LinkSpec[] = [];
      for (const ref of reg.outboundRefs) {
        const targetKey =
          ref.targetSingular === 'user'
            ? 'users'
            : this.bySingular.get(ref.targetSingular)?.backendCollectionKey;
        if (!targetKey) continue;
        links.push({
          name: ref.field,
          direction: 'outbound',
          targetSingular: ref.targetSingular,
          targetCollectionKey: targetKey,
          field: ref.field,
          isArray: ref.isArray,
        });
      }
      const parentSing = reg.def.parents?.[0];
      if (parentSing && reg.backendParentKey) {
        links.push({
          name: parentSing,
          direction: 'parent',
          targetSingular: parentSing,
          targetCollectionKey: reg.backendParentKey,
        });
      }
      for (const child of this.childResources.get(reg.def.singular) ?? []) {
        links.push({
          name: child.def.plural,
          direction: 'children',
          targetSingular: child.def.singular,
          targetCollectionKey: child.backendCollectionKey,
        });
      }
      const inbound = this.inboundRefs.get(reg.def.singular) ?? [];
      const countByFrom = new Map<string, number>();
      for (const r of inbound) {
        countByFrom.set(r.fromSingular, (countByFrom.get(r.fromSingular) ?? 0) + 1);
      }
      for (const r of inbound) {
        const fromReg = this.bySingular.get(r.fromSingular);
        if (!fromReg) continue;
        const multi = (countByFrom.get(r.fromSingular) ?? 0) > 1;
        links.push({
          name: multi ? `${fromReg.def.plural}.${r.field}` : fromReg.def.plural,
          direction: 'inbound',
          targetSingular: r.fromSingular,
          targetCollectionKey: r.fromCollectionKey,
          field: r.field,
          isArray: r.isArray,
        });
      }
      this.linksBySingular.set(reg.def.singular, links);
    }
  }

  /** All registered resources in topological parent-first order. */
  all(): RegisteredResource[] {
    return this.ordered;
  }

  getBySingular(singular: string): RegisteredResource | undefined {
    return this.bySingular.get(singular);
  }

  getByPublicKey(publicKey: string): RegisteredResource | undefined {
    return this.byPublicKey.get(publicKey);
  }

  getByBackendKey(backendKey: string): RegisteredResource | undefined {
    return this.byBackendKey.get(backendKey);
  }

  inboundReferencesTo(singular: string): InboundRef[] {
    return this.inboundRefs.get(singular) ?? [];
  }

  childrenOf(singular: string): RegisteredResource[] {
    return this.childResources.get(singular) ?? [];
  }

  linksFor(singular: string): LinkSpec[] {
    return this.linksBySingular.get(singular) ?? [];
  }

  /**
   * Parse an `/api/aep` path (without the `/api/aep` prefix or query string)
   * into its collection key, optional record id, backend path, and registered
   * resource definition.
   */
  resolvePath(rawPathname: string): {
    segments: string[];
    isCollection: boolean;
    publicCollectionKey: string;
    backendCollectionKey: string;
    backendPath: string;
    publicPath: string;
    recordId?: string;
    parentBackendPath: string;
    resource?: RegisteredResource;
  } | null {
    const clean = rawPathname.replace(/^\/+|\/+$/g, '');
    if (!clean) return null;
    const segments = clean.split('/');
    const isCollection = segments.length % 2 === 1;
    const collParts: string[] = [];
    const backendSegments = [...segments];
    for (let i = 0; i < segments.length; i += 2) {
      collParts.push(segments[i]!);
      backendSegments[i] = mapPublicSegmentToBackend(segments[i]!);
    }
    const publicCollectionKey = collParts.join('/');
    const backendCollectionKey = collParts.map(mapPublicSegmentToBackend).join('/');
    const resource = this.byPublicKey.get(publicCollectionKey);
    const parentBackendPath =
      segments.length >= 3
        ? backendSegments.slice(0, isCollection ? segments.length - 1 : segments.length - 2).join('/')
        : '';
    return {
      segments,
      isCollection,
      publicCollectionKey,
      backendCollectionKey,
      backendPath: backendSegments.join('/'),
      publicPath: segments.join('/'),
      recordId: isCollection ? undefined : segments[segments.length - 1],
      parentBackendPath,
      resource,
    };
  }
}

export function mapPublicSegmentToBackend(segment: string): string {
  if (segment === OPERATIONS_PUBLIC_PLURAL) return OPERATIONS_BACKEND_COLLECTION;
  if (segment === REVISIONS_PUBLIC_PLURAL) return REVISIONS_BACKEND_COLLECTION;
  return segment;
}

export function mapBackendSegmentToPublic(segment: string): string {
  if (segment === OPERATIONS_BACKEND_COLLECTION) return OPERATIONS_PUBLIC_PLURAL;
  if (segment === REVISIONS_BACKEND_COLLECTION) return REVISIONS_PUBLIC_PLURAL;
  return segment;
}

export function mapBackendPathToPublic(path: string): string {
  if (!path) return path;
  const parts = path.split('/');
  let changed = false;
  for (let i = 0; i < parts.length; i += 2) {
    const mapped = mapBackendSegmentToPublic(parts[i]!);
    if (mapped !== parts[i]) {
      parts[i] = mapped;
      changed = true;
    }
  }
  return changed ? parts.join('/') : path;
}

function topoSortDefs(defs: ResourceDefinition[]): ResourceDefinition[] {
  const placed = new Set<string>(['user', 'group']);
  const remaining = [...defs];
  const out: ResourceDefinition[] = [];
  while (remaining.length > 0) {
    const idx = remaining.findIndex((d) =>
      (d.parents ?? []).every((p) => placed.has(p)),
    );
    if (idx === -1) {
      // Unresolved parent (e.g. a dropped builtin); append remaining deterministically.
      out.push(...remaining);
      break;
    }
    const [next] = remaining.splice(idx, 1);
    out.push(next!);
    placed.add(next!.singular);
  }
  return out;
}
