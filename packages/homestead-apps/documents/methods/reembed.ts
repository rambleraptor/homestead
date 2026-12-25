/**
 * `documents/{id}:reembed` — migration support for the `full_text → file_text`
 * backfill.
 *
 * For one document, copies legacy `full_text` into the `file_text` companion (if
 * not already set) so `myhomestead/homestead` automatically indexes it into
 * unified FTS5 + semantic search. Safe to delete once every instance has been
 * migrated and the legacy `full_text` field is removed.
 */

import type { CustomMethodHandler } from '@rambleraptor/homestead-core/resources/types';
import { serverClient } from '@rambleraptor/homestead-core/server/client';
import { DOCUMENTS } from '../resources';
import type { Document } from '../types';

const handler: CustomMethodHandler = async ({ id, auth }) => {
  if (!id) {
    return Response.json(
      { error: 'Bad request', message: 'reembed is addressed on a single document' },
      { status: 400 },
    );
  }

  const documents = serverClient(auth.token).collection<Document>(DOCUMENTS);

  let doc: Document;
  try {
    doc = await documents.get(id);
  } catch {
    return Response.json(
      { error: 'Not found', message: `document ${id} not found` },
      { status: 404 },
    );
  }

  const text = (doc.file_text ?? doc.full_text ?? '').trim();

  // Bring the companion up to date so `myhomestead` indexes it for hybrid search.
  if (text && doc.file_text !== text) {
    await documents.record(id).update({ file_text: text });
  }

  return Response.json({ id, chars: text.length });
};

export default handler;
