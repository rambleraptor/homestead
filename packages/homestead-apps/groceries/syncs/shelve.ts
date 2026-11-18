/**
 * Put a newly added grocery item in its section of the store.
 *
 * A resource sync on `grocery` creates (server-side, after the write commits),
 * so it covers every way an item is added — the quick-add box, a photographed
 * list, the assistant, one added offline that syncs later — and adding stays a
 * name and Enter. It asks the same question `groceries:categorize` asks of the
 * whole list, about the one item, and saves the answer as its `category`; the
 * change feed then moves the row into its section on every open list.
 *
 * Without a Gemini key it does nothing: items stay unsorted, as before, and
 * "Sort by section" says what's missing. A refusal from the API throws, so the
 * dispatcher redelivers it later.
 *
 * Idempotent: it reads the item again first and leaves one that already has a
 * section (or is gone) alone.
 */

import type { SyncHandler } from '@rambleraptor/homestead-core/apps/sync';
import { serverClient } from '@rambleraptor/homestead-core/server/client';
import {
  decideChoices,
  isDecisionsConfigured,
} from '@rambleraptor/homestead-core/server/ai/decisions';
import { GROCERIES } from '../resources';
import { sectionOf } from '../sections';
import { SHELVING_INPUT, sectionQuestion } from '../shelving.server';

interface GroceryRecord {
  id: string;
  name?: string;
  category?: string;
}

function isNotFound(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 404;
}

const handler: SyncHandler = async (ctx) => {
  if (!isDecisionsConfigured()) return { skipped: 'no Gemini API key' };

  const record = serverClient(ctx.token, undefined, { origin: ctx.writeOrigin })
    .collection<GroceryRecord>(GROCERIES)
    .record(ctx.recordId);

  // The item as it is now: it may have been renamed, sorted, or removed since.
  let item: GroceryRecord;
  try {
    item = await record.get();
  } catch (error) {
    if (isNotFound(error)) return { skipped: 'deleted' };
    throw error;
  }
  const name = item.name?.trim();
  if (!name) return { skipped: 'no name' };
  if (sectionOf(item.category)) return { skipped: 'already in a section' };

  const { item: answer } = await decideChoices(SHELVING_INPUT, { item: sectionQuestion(name) });
  if (!answer) return { skipped: 'no answer' };

  try {
    await record.update({ category: answer.choice });
  } catch (error) {
    if (isNotFound(error)) return { skipped: 'deleted' };
    throw error;
  }
  return { section: answer.choice };
};

export default handler;
