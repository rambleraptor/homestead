/**
 * Behind-the-scenes trigger that extracts text from uploaded `ai`-enabled file
 * fields and writes the `<field>_text` companion field on the record.
 *
 * `myhomestead/homestead` automatically indexes `<field>_text` into unified
 * FTS5 + async chunked semantic embeddings (and purges embeddings on delete),
 * so no local `vectors.db` is needed.
 */

import { authenticate } from '@rambleraptor/homestead-core/server/aepbase';
import { serverClient } from '@rambleraptor/homestead-core/server/client';
import { sha256Hex } from '@rambleraptor/homestead-core/server/hash';
import { operationStore } from '@rambleraptor/homestead-core/server/operations';
import { makeOperationLogger } from '@rambleraptor/homestead-core/resources/operations';
import { runOperationJob } from '@rambleraptor/homestead-core/resources/operation-runner';
import { indexFile } from '@rambleraptor/homestead-core/server/vectors/index-file';
import {
  aiFileFields,
  resolveEmbedOptions,
} from '@rambleraptor/homestead-core/resources/ai-fields';
import type { FieldDef, ResourceDefinition } from '@rambleraptor/homestead-core/resources/types';
import { getAllResourceDefs } from '../app-registry';
import { createLogger } from '../log';
import { parseCrudWrite, idFromCreateBody } from './file-index-paths';

const log = createLogger('file-index');

export type Passthrough = (request: Request, path: string) => Promise<Response>;

let cache: Map<string, ResourceDefinition> | null = null;
function aiFileResources(): Map<string, ResourceDefinition> {
  if (!cache) {
    cache = new Map();
    for (const def of getAllResourceDefs()) {
      if (def.parents?.length) continue;
      if (aiFileFields(def).length > 0) cache.set(def.plural, def);
    }
  }
  return cache;
}

export async function handleCrudWithIndexing(
  request: Request,
  path: string,
  passthrough: Passthrough,
): Promise<Response | null> {
  const method = request.method;
  if (method !== 'POST' && method !== 'PATCH' && method !== 'PUT') {
    return null;
  }
  const write = parseCrudWrite(path);
  if (!write) return null;
  const def = aiFileResources().get(write.plural);
  if (!def) return null;

  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.includes('multipart/form-data')) return null;

  const bytes = new Uint8Array(await request.arrayBuffer());
  const form = await new Response(bytes, {
    headers: { 'content-type': contentType },
  }).formData();

  const uploaded = aiFileFields(def).filter(
    ([name]) => form.get(name) instanceof Blob,
  );

  const forward = new Request(request.url, {
    method,
    headers: request.headers,
    body: bytes,
  });
  const res = await passthrough(forward, path);
  if (!res.ok || uploaded.length === 0) return res;

  const recordId = write.id ?? idFromCreateBody(await res.clone().json().catch(() => null));
  if (!recordId) return res;

  const auth = await authenticate(request);
  if (!auth) return res;

  for (const [fieldName, field] of uploaded) {
    await startIndexOperation({
      def,
      plural: write.plural,
      recordId,
      fieldName,
      field,
      token: auth.token,
      userId: auth.user.id,
    });
  }

  if (def.fields.content_hash && uploaded.length === 1) {
    const blob = form.get(uploaded[0]![0]);
    if (blob instanceof Blob) {
      const created = await res.clone().json().catch(() => null);
      const existing = typeof created?.content_hash === 'string' ? created.content_hash : undefined;
      void stampContentHash(def, write.plural, recordId, blob, existing, auth.token);
    }
  }
  return res;
}

async function stampContentHash(
  def: ResourceDefinition,
  plural: string,
  recordId: string,
  blob: Blob,
  existing: string | undefined,
  token: string,
): Promise<void> {
  try {
    const hash = sha256Hex(new Uint8Array(await blob.arrayBuffer()));
    if (hash === existing) return;
    await serverClient(token).collection(plural).record(recordId).update({ content_hash: hash });
  } catch (err) {
    logFailure('content-hash', def.singular, recordId, err);
  }
}

async function startIndexOperation(input: {
  def: ResourceDefinition;
  plural: string;
  recordId: string;
  fieldName: string;
  field: FieldDef;
  token: string;
  userId: string;
}): Promise<void> {
  const { def, plural, recordId, fieldName, field, token, userId } = input;
  let op;
  try {
    op = await operationStore.create({
      token,
      method: `${plural}/${recordId}:index-file`,
      title: `Index ${fieldName}`,
      createdBy: userId,
      status: 'pending',
    });
  } catch (err) {
    logFailure('index', def.singular, recordId, err);
    return;
  }

  const opId = op.id;
  const logger = makeOperationLogger(operationStore, { token, id: opId });
  void runOperationJob({
    store: operationStore,
    token,
    operationId: opId,
    log: (message) => logger.log(message),
    work: () =>
      indexFile({
        resource: def.singular,
        plural,
        record: recordId,
        field: fieldName,
        embed: resolveEmbedOptions(field),
        token,
      }),
    timeoutLabel: `index ${def.singular}/${recordId}`,
  });
}

function logFailure(what: string, resource: string, record: string, err: unknown): void {
  log.error(`${what} failed`, { resource: `${resource}/${record}`, err });
}
