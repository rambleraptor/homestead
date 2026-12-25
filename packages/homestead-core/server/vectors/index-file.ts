/**
 * The generic "index a file field" pipeline — the platform-level equivalent of
 * the documents app's `classify`, but for any resource's `ai`-enabled file
 * field. Triggered behind the scenes by the `/api/aep` gateway on upload (see
 * `homestead-server/src/routes/file-index-trigger.ts`), it:
 *
 *   1. downloads the stored file (over loopback, as the caller),
 *   2. extracts its full text (a vision model for PDFs/images; a plain decode
 *      for text files) into the companion `<field>_text` field.
 *
 * `myhomestead/homestead` automatically indexes `<field>_text` into unified
 * FTS5 + async chunked semantic embeddings, so no local vector store is needed.
 */

import { z } from 'zod';
import { HomesteadError } from '@rambleraptor/homestead-client';
import { serverClient } from '../client';
import { isAiConfigured } from '../ai/config';
import { aiGenerateObject, type ModelMessage } from '../ai/generate';
import { companionTextField } from '../../resources/ai-fields';
import { sniffMediaType } from '../../resources/media-type';
import type { EmbedOptions } from '../../resources/types';

/** Heuristic: are these bytes plausibly UTF-8 text (no NULs, mostly printable)? */
function looksLikeText(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 4096);
  if (n === 0) return false;
  let control = 0;
  for (let i = 0; i < n; i++) {
    const c = bytes[i];
    if (c === 0) return false; // NUL → binary
    // Allow tab/newline/carriage-return; count other C0 controls.
    if (c < 0x09 || (c > 0x0d && c < 0x20)) control++;
  }
  return control / n < 0.1;
}

const EXTRACT_PROMPT =
  "Transcribe this document's full text verbatim into \"text\". Include every " +
  'page in reading order. Preserve line breaks and labels; do not summarize, ' +
  'correct, translate, or reorder anything. If the document has no readable ' +
  'text, return an empty string.';

/** Pull the file's full text: vision model for pdf/image, decode for text. */
async function extractText(bytes: Uint8Array): Promise<string> {
  const mediaType = sniffMediaType(bytes);
  if (!mediaType) {
    if (looksLikeText(bytes)) return new TextDecoder().decode(bytes).trim();
    // Unknown binary we can't read — nothing to index.
    return '';
  }
  // Recognized, but not something every vision model accepts.
  if (mediaType === 'image/heic' || mediaType === 'image/heif') return '';
  if (!isAiConfigured()) {
    throw new Error('AI is not configured — cannot extract text from this file');
  }
  const base64 = Buffer.from(bytes).toString('base64');
  const messages: ModelMessage[] = [
    {
      role: 'user',
      content: [
        { type: 'text', text: EXTRACT_PROMPT },
        { type: 'file', data: base64, mediaType },
      ],
    },
  ];
  const { text } = await aiGenerateObject({
    messages,
    schema: z.object({ text: z.string().describe('The full text, verbatim.') }),
  });
  return text.trim();
}

export interface IndexFileInput {
  /** Resource singular, e.g. `document`. */
  resource: string;
  /** Resource plural, for the loopback aep calls, e.g. `documents`. */
  plural: string;
  /** Record id. */
  record: string;
  /** File field name, e.g. `file`. */
  field: string;
  /** Resolved embed options, or null when the field only extracts text. */
  embed?: Required<EmbedOptions> | null;
  /** Caller's bearer token — the pipeline acts as the uploader. */
  token: string;
}

export interface IndexFileResult {
  field: string;
  /** Characters of text extracted. */
  chars: number;
}

/**
 * Run the extract → store-text pipeline for one file field.
 * `myhomestead` automatically indexes the written `<field>_text` companion
 * into FTS5 + semantic search. Throws on hard failures (download, extraction);
 * the caller (the gateway trigger) records that on the operation.
 */
export async function indexFile(input: IndexFileInput): Promise<IndexFileResult> {
  const { plural, record, field, token } = input;

  const ref = serverClient(token).collection(plural).record(record);

  let bytes: Uint8Array;
  try {
    const blob = await ref.download(field);
    bytes = new Uint8Array(await blob.arrayBuffer());
  } catch (err) {
    const detail = err instanceof HomesteadError ? err.code : err;
    throw new Error(`could not read ${plural}/${record} field "${field}": ${detail}`);
  }

  const text = await extractText(bytes);

  // Store the extracted text on the companion field so `myhomestead` indexes it
  // for hybrid FTS5 + semantic search and the chat model can read the document.
  await ref.update({ [companionTextField(field)]: text });

  return { field, chars: text.length };
}
