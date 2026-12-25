/**
 * Field-level translation, validation, encryption, secret masking, and blob
 * bridging for the `myhomestead` thin adapter.
 *
 * This module implements the `rambleraptor/homestead` field semantics that
 * `myhomestead/homestead` does not natively perform in Rust:
 *   - `default`, `defaultFromFlag`, `stamp: 'create'`
 *   - JSON Schema constraints (`minimum`, `maximum`, `pattern`, `minLength`, etc.)
 *   - `immutable` & `system` field enforcement
 *   - `encrypted: true` (AES-256-GCM envelope via `security/crypto.ts`)
 *   - `secret: true | { hint }` (write-only encrypted envelope + `{ $secret }` descriptor)
 *   - JSON-encoded open `object` / `variants` / nested `file` arrays
 *   - Multipart file upload ↔ `myhomestead` `/v1/blobs` + `:download`
 */

import type { FieldDef } from '@rambleraptor/homestead-core/resources/types';
import type { MyHomesteadBackend } from '../backend/process';
import {
  decryptBytes,
  decryptText,
  encryptBytes,
  encryptText,
  encryptionEnabled,
  isEncryptedContainer,
  isEncryptedText,
  MissingMasterKeyError,
} from '../security/crypto';
import { generateId, nowRFC3339 } from '../security/time';
import { mapBackendPathToPublic, type RegisteredResource } from './registry';

export interface SecretDescriptor {
  $secret: true;
  set: boolean;
  set_time?: string;
  hint?: string;
}

interface StoredSecretEnvelope {
  v: 1;
  ct: string;
  set_time: string;
  hint?: string;
}

export interface StoredFileMeta {
  id: string;
  blob_path: string;
  name: string;
  media_type: string;
  size: number;
  encrypted: boolean;
}

export class AdapterValidationError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'AdapterValidationError';
  }
}

export function isSecretDescriptor(value: unknown): value is SecretDescriptor {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    (value as Record<string, unknown>).$secret === true
  );
}

function computeHint(plaintext: string, hintLen?: number): string | undefined {
  if (!hintLen || hintLen < 1) return undefined;
  const clamped = Math.min(8, Math.max(1, Math.floor(hintLen)));
  if (plaintext.length < clamped * 3) return undefined;
  return `\u2026${plaintext.slice(-clamped)}`;
}

/** Build the public `{ $secret }` descriptor from a stored secret column value. */
export function maskSecretValue(stored: unknown): SecretDescriptor {
  if (typeof stored !== 'string' || stored === '') {
    return { $secret: true, set: false };
  }
  try {
    const env = JSON.parse(stored) as Partial<StoredSecretEnvelope>;
    if (env && env.v === 1 && typeof env.ct === 'string') {
      return {
        $secret: true,
        set: true,
        ...(env.set_time ? { set_time: env.set_time } : {}),
        ...(env.hint ? { hint: env.hint } : {}),
      };
    }
  } catch {
    // Legacy or malformed stored value — report as set without leaking content.
  }
  return { $secret: true, set: true };
}

/** Decrypt a stored secret column value for in-process `readSecret()`. */
export function unwrapSecretValue(
  stored: unknown,
  keyId: string,
  field: FieldDef,
): unknown {
  if (typeof stored !== 'string' || stored === '') return null;
  let ct = stored;
  try {
    const env = JSON.parse(stored) as Partial<StoredSecretEnvelope>;
    if (env && env.v === 1 && typeof env.ct === 'string') {
      ct = env.ct;
    }
  } catch {
    // Raw ciphertext fallback.
  }
  const plain = decryptText(ct, keyId);
  if (field.type === 'object' || field.type === 'array') {
    try {
      return JSON.parse(plain);
    } catch {
      return plain;
    }
  }
  return plain;
}

/**
 * Validate JSON-Schema constraints that `myhomestead/homestead` does not yet
 * enforce natively (`integer` whole-number check, string length/regex, numeric
 * bounds/step, array length/uniqueness). Basic scalar, array, and `enum` type
 * checks are enforced natively by `myhomestead`.
 */
export function validateFieldValue(name: string, field: FieldDef, value: unknown): void {
  if (value === undefined || value === null) return;

  if (field.type === 'string' && typeof value === 'string') {
    const len = [...value].length;
    if (field.minLength !== undefined && len < field.minLength) {
      throw new AdapterValidationError(
        400,
        `field "${name}" must be at least ${field.minLength} characters`,
      );
    }
    if (field.maxLength !== undefined && len > field.maxLength) {
      throw new AdapterValidationError(
        400,
        `field "${name}" must be at most ${field.maxLength} characters`,
      );
    }
    if (field.pattern !== undefined) {
      const re = new RegExp(field.pattern);
      if (!re.test(value)) {
        throw new AdapterValidationError(
          400,
          `field "${name}" does not match pattern ${field.pattern}`,
        );
      }
    }
  } else if ((field.type === 'number' || field.type === 'integer') && typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new AdapterValidationError(400, `field "${name}" must be a finite number`);
    }
    if (field.type === 'integer' && !Number.isInteger(value)) {
      throw new AdapterValidationError(400, `field "${name}" must be an integer`);
    }
    if (field.minimum !== undefined && value < field.minimum) {
      throw new AdapterValidationError(400, `field "${name}" must be >= ${field.minimum}`);
    }
    if (field.maximum !== undefined && value > field.maximum) {
      throw new AdapterValidationError(400, `field "${name}" must be <= ${field.maximum}`);
    }
    if (field.exclusiveMinimum !== undefined && value <= field.exclusiveMinimum) {
      throw new AdapterValidationError(
        400,
        `field "${name}" must be > ${field.exclusiveMinimum}`,
      );
    }
    if (field.exclusiveMaximum !== undefined && value >= field.exclusiveMaximum) {
      throw new AdapterValidationError(
        400,
        `field "${name}" must be < ${field.exclusiveMaximum}`,
      );
    }
    if (field.multipleOf !== undefined && field.multipleOf > 0) {
      const quotient = value / field.multipleOf;
      if (Math.abs(quotient - Math.round(quotient)) > 1e-9) {
        throw new AdapterValidationError(
          400,
          `field "${name}" must be a multiple of ${field.multipleOf}`,
        );
      }
    }
  } else if (field.type === 'array' && Array.isArray(value)) {
    if (field.minItems !== undefined && value.length < field.minItems) {
      throw new AdapterValidationError(
        400,
        `field "${name}" must have at least ${field.minItems} items`,
      );
    }
    if (field.maxItems !== undefined && value.length > field.maxItems) {
      throw new AdapterValidationError(
        400,
        `field "${name}" must have at most ${field.maxItems} items`,
      );
    }
    if (field.uniqueItems) {
      const seen = new Set<string>();
      for (const item of value) {
        const key = JSON.stringify(item);
        if (seen.has(key)) {
          throw new AdapterValidationError(400, `field "${name}" must contain unique items`);
        }
        seen.add(key);
      }
    }
  }
}

/**
 * Upload a raw binary payload to `myhomestead` `/v1/blobs` (encrypting bytes
 * with the instance master key when configured).
 */
export async function uploadBlobToBackend(
  backend: MyHomesteadBackend,
  token: string,
  blob: Blob,
  filename: string,
  keyId: string,
  owner?: string,
): Promise<StoredFileMeta> {
  const rawBytes = new Uint8Array(await blob.arrayBuffer());
  const encrypted = encryptionEnabled();
  const bodyBytes = encrypted ? new Uint8Array(encryptBytes(rawBytes, keyId)) : rawBytes;
  const mediaType = blob.type || 'application/octet-stream';

  const qs = owner ? `?owner=${encodeURIComponent(owner)}` : '';
  const res = await backend.rawFetch(`/v1/blobs${qs}`, {
    method: 'POST',
    token,
    headers: {
      'Content-Type': encrypted ? 'application/octet-stream' : mediaType,
    },
    body: bodyBytes,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new AdapterValidationError(res.status, `blob upload failed: ${detail}`);
  }
  const uploaded = (await res.json()) as { path: string; id: string };
  return {
    id: generateId('f'),
    blob_path: uploaded.path,
    name: filename || 'file',
    media_type: mediaType,
    size: rawBytes.byteLength,
    encrypted,
  };
}

/**
 * Download and (if encrypted) decrypt a stored file from `myhomestead` `/v1/blobs`.
 */
export async function downloadBlobFromBackend(
  backend: MyHomesteadBackend,
  token: string,
  meta: StoredFileMeta,
  keyId: string,
): Promise<Response> {
  const res = await backend.rawFetch(`/v1/${meta.blob_path}:download`, {
    method: 'GET',
    token,
  });
  if (!res.ok) return res;
  const raw = new Uint8Array(await res.arrayBuffer());
  const bytes =
    meta.encrypted || isEncryptedContainer(raw)
      ? new Uint8Array(decryptBytes(raw, keyId))
      : raw;

  const safeName = meta.name.replace(/["\\\r\n]/g, '_');
  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': meta.media_type || 'application/octet-stream',
      'Content-Length': String(bytes.byteLength),
      'Content-Disposition': `inline; filename="${safeName}"`,
      'Cache-Control': 'private, no-store',
    },
  });
}

/**
 * Parse a `multipart/form-data` write body into a plain JSON object plus
 * uploaded blob metadata (supporting both top-level file fields and nested
 * `$upload` placeholders from `@rambleraptor/homestead-client`).
 */
export async function parseMultipartWrite(
  req: Request,
  reg: RegisteredResource,
  backend: MyHomesteadBackend,
  token: string,
  keyId: string,
  owner?: string,
): Promise<Record<string, unknown>> {
  const form = await req.formData();
  const payload: Record<string, unknown> = {};

  // Check if `@rambleraptor/homestead-client` sent a JSON `@data` / `$body` part.
  const uploadsByKey = new Map<string, StoredFileMeta>();
  const rawParts: Array<[string, FormDataEntryValue]> = [];
  form.forEach((value, key) => {
    rawParts.push([key, value]);
  });

  for (const [key, value] of rawParts) {
    if (value instanceof Blob) {
      const filename = 'name' in value && typeof value.name === 'string' ? value.name : key;
      const meta = await uploadBlobToBackend(backend, token, value, filename, keyId, owner);
      uploadsByKey.set(key, meta);
      if (reg.topLevelFileFields.has(key)) {
        payload[key] = meta;
      }
      continue;
    }

    // String form field.
    const fieldDef = reg.def.fields[key];
    if (!fieldDef) {
      // Unpack `resource` / `@data` / `$body` JSON envelopes onto the payload root.
      try {
        const parsed = JSON.parse(value) as unknown;
        if (
          (key === 'resource' || key === '@data' || key === '$body') &&
          parsed &&
          typeof parsed === 'object' &&
          !Array.isArray(parsed)
        ) {
          Object.assign(payload, parsed as Record<string, unknown>);
        } else {
          payload[key] = parsed;
        }
      } catch {
        payload[key] = value;
      }
      continue;
    }
    if (fieldDef.type === 'number' || fieldDef.type === 'integer') {
      const n = Number(value);
      payload[key] = value === '' ? undefined : Number.isFinite(n) ? n : value;
    } else if (fieldDef.type === 'boolean') {
      payload[key] = value === 'true' || value === '1';
    } else if (fieldDef.type === 'object' || fieldDef.type === 'array') {
      try {
        payload[key] = JSON.parse(value);
      } catch {
        payload[key] = value;
      }
    } else {
      payload[key] = value;
    }
  }

  // Resolve nested `{ $upload: "<partKey>" }` placeholders in arrays/objects.
  const resolvePlaceholders = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(resolvePlaceholders);
    if (node && typeof node === 'object') {
      const obj = node as Record<string, unknown>;
      if (typeof obj.$upload === 'string') {
        const uploaded = uploadsByKey.get(obj.$upload);
        if (!uploaded) {
          throw new AdapterValidationError(400, `missing upload part "${obj.$upload}"`);
        }
        return uploaded;
      }
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        out[k] = resolvePlaceholders(v);
      }
      return out;
    }
    return node;
  };

  for (const [k, v] of Object.entries(payload)) {
    if (reg.nestedFileFields.has(k)) {
      payload[k] = resolvePlaceholders(v);
    }
  }

  return payload;
}

export interface PrepareWriteOptions {
  reg: RegisteredResource;
  mode: 'create' | 'update';
  keyId: string;
  body: Record<string, unknown>;
  /** Existing backend record (raw stored fields) for immutable / secret preservation. */
  existing?: Record<string, unknown> | null;
  /** True when called from trusted internal server code (allows `system: true` fields). */
  isSystemWrite?: boolean;
  /** Live lookup for `defaultFromFlag` (e.g. groceries `default_store`). */
  readAppFlag?: (app: string, key: string) => Promise<string | undefined>;
}

/**
 * `myhomestead` reserves `created_by` as an internal envelope key, whereas
 * `rambleraptor` apps declare `created_by` as an explicit user-reference field.
 * The adapter maps it transparently to `hs_created_by` in storage.
 */
export const BACKEND_CREATED_BY_FIELD = 'hs_created_by';

export function toBackendFieldName(name: string): string {
  return name === 'created_by' ? BACKEND_CREATED_BY_FIELD : name;
}

export function fromBackendFieldName(name: string): string {
  return name === BACKEND_CREATED_BY_FIELD ? 'created_by' : name;
}

/** Translate field references inside a CEL filter or order_by string. */
export function translateFilterFields(expr: string): string {
  return expr.replace(/\bcreated_by\b/g, BACKEND_CREATED_BY_FIELD);
}

/**
 * Validate, apply defaults/stamps, encrypt `encrypted`/`secret` fields, and
 * JSON-encode complex fields before sending a create/update body to `myhomestead`.
 */
export async function prepareWritePayload(
  opts: PrepareWriteOptions,
): Promise<Record<string, unknown>> {
  const { reg, mode, keyId, body, existing, isSystemWrite = false, readAppFlag } = opts;
  const out: Record<string, unknown> = {};

  // Strip engine-managed envelope keys that clients sometimes echo back.
  const ENVELOPE_IGNORE = new Set([
    'id',
    'path',
    'parent',
    'create_time',
    'update_time',
    'delete_time',
    'etag',
    '$included',
    'created',
    'updated',
  ]);

  // On create, apply defaults, defaultFromFlag, and `stamp: 'create'`.
  const working: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    if (ENVELOPE_IGNORE.has(k)) continue;
    working[k] = v;
  }

  if (mode === 'create') {
    for (const [name, field] of Object.entries(reg.def.fields)) {
      const current = working[name];
      const missing = current === undefined || current === null || current === '';
      if (!missing) continue;
      if (field.stamp === 'create') {
        working[name] = nowRFC3339();
      } else if (field.default !== undefined) {
        working[name] = field.default;
      } else if (field.defaultFromFlag && readAppFlag) {
        const flagVal = await readAppFlag(
          field.defaultFromFlag.app,
          field.defaultFromFlag.key,
        );
        if (flagVal) working[name] = flagVal;
      }
    }
  }

  for (const [name, value] of Object.entries(working)) {
    const backendKey = toBackendFieldName(name);

    // Allow synthesized `<field>_text` companion fields.
    if (reg.aiTextFields.has(name)) {
      if (typeof value === 'string') {
        out[backendKey] = encryptionEnabled() ? encryptText(value, keyId) : value;
      } else if (value === null) {
        out[backendKey] = null;
      }
      continue;
    }

    const field = reg.def.fields[name];
    if (!field) {
      // Ignore unknown extra fields on write rather than crashing legacy callers,
      // unless it's `owner` (passed through when explicitly set by adapter).
      if (name === 'owner' && typeof value === 'string') {
        out[name] = value;
      }
      continue;
    }

    // System fields: drop from non-system client writes.
    if (field.system && !isSystemWrite) {
      continue;
    }

    // Immutable fields: reject updates that attempt to change an already-set value.
    if (mode === 'update' && field.immutable && value !== undefined) {
      const prev = existing?.[backendKey] ?? existing?.[name];
      if (prev !== undefined && prev !== null && JSON.stringify(prev) !== JSON.stringify(value)) {
        throw new AdapterValidationError(400, `field "${name}" is immutable and cannot be changed`);
      }
      continue;
    }

    // Secret fields: write-only encrypted envelope.
    if (reg.secretFields.has(name)) {
      if (value === undefined || isSecretDescriptor(value)) {
        // Keep existing secret untouched.
        continue;
      }
      if (value === null || value === '') {
        out[backendKey] = null;
        continue;
      }
      if (!encryptionEnabled()) {
        throw new AdapterValidationError(
          400,
          `cannot save secret field "${name}": no master key configured`,
        );
      }
      const plaintext =
        typeof value === 'string' ? value : JSON.stringify(value);
      const spec = reg.secretFields.get(name);
      const env: StoredSecretEnvelope = {
        v: 1,
        ct: encryptText(plaintext, keyId),
        set_time: nowRFC3339(),
        ...(typeof value === 'string' && spec?.hint
          ? { hint: computeHint(value, spec.hint) }
          : {}),
      };
      out[backendKey] = JSON.stringify(env);
      continue;
    }

    // Encrypted fields: AES-256-GCM ciphertext at rest.
    if (reg.encryptedFields.has(name)) {
      if (value === undefined) continue;
      if (value === null || value === '') {
        out[backendKey] = value === '' ? '' : null;
        continue;
      }
      if (!encryptionEnabled()) {
        throw new AdapterValidationError(
          400,
          `cannot save encrypted field "${name}": no master key configured`,
        );
      }
      const plaintext = typeof value === 'string' ? value : JSON.stringify(value);
      out[backendKey] = encryptText(plaintext, keyId);
      continue;
    }

    // Normalize empty string `""` → `null` on optional enum fields so
    // `myhomestead`'s native `kind: 'enum'` validation accepts cleared values.
    if (field.type === 'string' && field.enum?.length && value === '' && !field.enum.includes('')) {
      out[backendKey] = null;
      continue;
    }

    // Validate constraints not yet enforced natively by `myhomestead`.
    if (value !== undefined && value !== null) {
      validateFieldValue(name, field, value);
    }

    // JSON-encoded complex fields (objects, variants, top-level files, nested-file arrays).
    if (reg.jsonEncodedFields.has(name)) {
      if (value === undefined) continue;
      if (
        mode === 'update' &&
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        !reg.topLevelFileFields.has(name)
      ) {
        let baseObj: Record<string, unknown> = {};
        const prevRaw = existing?.[backendKey] ?? existing?.[name];
        if (typeof prevRaw === 'string' && prevRaw !== '') {
          try {
            const parsed = JSON.parse(prevRaw) as unknown;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              baseObj = parsed as Record<string, unknown>;
            }
          } catch {
            // ignore
          }
        } else if (prevRaw && typeof prevRaw === 'object' && !Array.isArray(prevRaw)) {
          baseObj = prevRaw as Record<string, unknown>;
        }
        const merged = applyJsonMergePatch(baseObj, value as Record<string, unknown>);
        out[backendKey] = JSON.stringify(merged);
      } else {
        out[backendKey] = value === null ? null : JSON.stringify(value);
      }
      continue;
    }

    if (value !== undefined) {
      out[backendKey] = value;
    }
  }

  return out;
}

/** RFC 7396 JSON Merge Patch: `null` deletes a key, objects merge recursively. */
function applyJsonMergePatch(
  target: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) {
      delete out[k];
    } else if (typeof v === 'object' && !Array.isArray(v)) {
      const prev = out[k];
      out[k] = applyJsonMergePatch(
        prev && typeof prev === 'object' && !Array.isArray(prev)
          ? (prev as Record<string, unknown>)
          : {},
        v as Record<string, unknown>,
      );
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Append revision fractional seconds to `update_time` when `etag` revision > 1
 * so two writes within the same second produce distinct `If-Match` versions
 * while keeping `create_time === update_time` on initial create (`r1`).
 */
export function versionedUpdateTime(raw: Record<string, unknown>): string | undefined {
  const ut = typeof raw.update_time === 'string' ? raw.update_time : undefined;
  if (!ut) return undefined;
  const etag = typeof raw.etag === 'string' ? raw.etag.replace(/^W\//, '').replace(/^"|"$/g, '') : '';
  const revMatch = /^r(\d+)$/.exec(etag);
  if (revMatch) {
    const rev = Number(revMatch[1]);
    if (rev > 1 && ut.endsWith('Z') && !ut.includes('.')) {
      const ms = String(rev % 1000).padStart(3, '0');
      return `${ut.slice(0, -1)}.${ms}Z`;
    }
  }
  return ut;
}

/**
 * Transform a raw record returned by `myhomestead` into the public
 * `rambleraptor/homestead` API shape:
 *   - Map `homestead-operations/...` back to `operations/...`
 *   - Parse JSON-encoded fields (`object`, `variants`, `file` descriptors)
 *   - Decrypt `encrypted` fields and `<field>_text` companions
 *   - Mask `secret` fields to `{ $secret: true, set, ... }`
 *   - Attach download URLs for top-level and nested file fields
 */
export function transformReadRecord(
  reg: RegisteredResource,
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...raw };
  const vUpdate = versionedUpdateTime(raw);
  if (vUpdate) out.update_time = vUpdate;
  if (BACKEND_CREATED_BY_FIELD in out) {
    out.created_by = out[BACKEND_CREATED_BY_FIELD];
    delete out[BACKEND_CREATED_BY_FIELD];
  }
  const backendPath = typeof raw.path === 'string' ? raw.path : '';
  const publicPath = mapBackendPathToPublic(backendPath);
  if (publicPath) out.path = publicPath;
  const keyId = publicPath || backendPath;

  // Mask every declared secret field (always present as `{ $secret }` descriptor).
  for (const name of reg.secretFields.keys()) {
    out[name] = maskSecretValue(raw[name]);
  }

  // Decrypt encrypted fields.
  for (const name of reg.encryptedFields) {
    const val = raw[name];
    if (typeof val !== 'string' || val === '') continue;
    try {
      const plain = isEncryptedText(val) ? decryptText(val, keyId) : val;
      const field = reg.def.fields[name];
      if (field && (field.type === 'object' || field.type === 'array')) {
        try {
          out[name] = JSON.parse(plain);
        } catch {
          out[name] = plain;
        }
      } else {
        out[name] = plain;
      }
    } catch (err) {
      if (err instanceof MissingMasterKeyError) {
        out[name] = undefined;
      } else {
        throw err;
      }
    }
  }

  // Decrypt `<field>_text` companions if encrypted.
  for (const name of reg.aiTextFields) {
    const val = raw[name];
    if (typeof val === 'string' && isEncryptedText(val)) {
      try {
        out[name] = decryptText(val, keyId);
      } catch {
        // Leave unset if key missing.
      }
    }
  }

  // Decode JSON-encoded fields.
  for (const name of reg.jsonEncodedFields) {
    const val = raw[name];
    if (typeof val !== 'string' || val === '') continue;
    try {
      const parsed = JSON.parse(val) as unknown;
      if (reg.topLevelFileFields.has(name) && parsed && typeof parsed === 'object') {
        const meta = parsed as StoredFileMeta;
        out[name] = {
          id: meta.id,
          url: `/api/aep/${publicPath}:download?field=${encodeURIComponent(name)}`,
          name: meta.name,
          media_type: meta.media_type,
          size: meta.size,
          encrypted: meta.encrypted,
        };
      } else if (reg.nestedFileFields.has(name)) {
        out[name] = attachNestedDownloadUrls(parsed, publicPath);
      } else {
        out[name] = parsed;
      }
    } catch {
      out[name] = val;
    }
  }

  return out;
}

function attachNestedDownloadUrls(node: unknown, publicPath: string): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => attachNestedDownloadUrls(item, publicPath));
  }
  if (node && typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if (typeof obj.blob_path === 'string' && typeof obj.id === 'string') {
      return {
        id: obj.id,
        url: `/api/aep/${publicPath}:download?file=${encodeURIComponent(obj.id)}`,
        name: obj.name,
        media_type: obj.media_type,
        size: obj.size,
        encrypted: Boolean(obj.encrypted),
      };
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = attachNestedDownloadUrls(v, publicPath);
    }
    return out;
  }
  return node;
}

/** Find a stored file descriptor (top-level by `field` or nested by `fileId`) inside raw record data. */
export function findStoredFileMeta(
  reg: RegisteredResource,
  raw: Record<string, unknown>,
  opts: { field?: string; fileId?: string },
): StoredFileMeta | null {
  if (opts.field) {
    const val = raw[opts.field];
    if (typeof val === 'string') {
      try {
        const parsed = JSON.parse(val) as Partial<StoredFileMeta>;
        if (parsed && typeof parsed.blob_path === 'string') {
          return parsed as StoredFileMeta;
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  if (opts.fileId) {
    const search = (node: unknown): StoredFileMeta | null => {
      if (Array.isArray(node)) {
        for (const item of node) {
          const hit = search(item);
          if (hit) return hit;
        }
      } else if (node && typeof node === 'object') {
        const obj = node as Record<string, unknown>;
        if (obj.id === opts.fileId && typeof obj.blob_path === 'string') {
          return obj as unknown as StoredFileMeta;
        }
        for (const v of Object.values(obj)) {
          const hit = search(v);
          if (hit) return hit;
        }
      }
      return null;
    };

    for (const fieldName of [...reg.topLevelFileFields, ...reg.nestedFileFields]) {
      const val = raw[fieldName];
      if (typeof val !== 'string') continue;
      try {
        const hit = search(JSON.parse(val));
        if (hit) return hit;
      } catch {
        // ignore
      }
    }
    return null;
  }

  // Default: first populated top-level file field.
  for (const fieldName of reg.topLevelFileFields) {
    const hit = findStoredFileMeta(reg, raw, { field: fieldName });
    if (hit) return hit;
  }
  return null;
}
