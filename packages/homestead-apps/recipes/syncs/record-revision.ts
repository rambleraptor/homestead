/**
 * Recipe history: every edit to what a recipe says to cook is saved as a
 * revision under it (`recipes/{id}/revisions`).
 *
 * A resource sync on `recipe` (server-side, after the write commits), so it
 * covers every way a recipe changes — the edit form, the edit box, the
 * assistant, an import, the API. A create saves revision 1, the original. A
 * recipe that predates history gets its original saved from the pre-edit state
 * the first time it's edited.
 *
 * Edits by the same person within {@link COALESCE_MS} of their last revision
 * fold into it unless the edit carries a note. A note (`change_note` on the
 * recipe) is recorded with its revision and then cleared from the recipe.
 *
 * Idempotent: a revision's id is derived from the recipe and the write it
 * records, and a revision whose contents already match the recipe means this
 * change was recorded — so a retried delivery adds nothing.
 */

import { HomesteadError } from '@rambleraptor/homestead-client';
import type { SyncHandler } from '@rambleraptor/homestead-core/apps/sync';
import { serverClient } from '@rambleraptor/homestead-core/server/client';
import { RECIPES, RECIPE_REVISIONS } from '../resources';
import type { Recipe, RecipeRevision } from '../types';
import { COALESCE_MS, noteOf, sameBody, snapshotPatch } from '../utils/history';

/** A revision id derived from the recipe and what it records. */
export async function revisionIdFor(recipeId: string, key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${recipeId}\n${key}`));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return `rv${hex.slice(0, 30)}`;
}

const handler: SyncHandler = async (ctx) => {
  const recipe = ctx.record as unknown as Recipe | null;
  if (!recipe) return { skipped: 'deleted' };
  const previous = ctx.previous as unknown as Recipe | null;

  const client = serverClient(ctx.token, undefined, { origin: ctx.writeOrigin });
  const recipeRef = client.collection<Recipe>(RECIPES).record(ctx.recordId);
  const revisions = recipeRef.collection<RecipeRevision>(RECIPE_REVISIONS);

  const create = async (number: number, source: Recipe, key: string, extra: Partial<RecipeRevision>) => {
    const id = await revisionIdFor(ctx.recordId, key);
    try {
      return await revisions.create({ number, ...snapshotPatch(source), ...extra }, { id });
    } catch (error) {
      // Saved by an earlier delivery of this change.
      if (error instanceof HomesteadError && error.code === 409) return revisions.get(id);
      throw error;
    }
  };

  const note = noteOf(recipe) !== noteOf(previous) ? noteOf(recipe) : undefined;
  let latest = (await revisions.page({ orderBy: '-number', pageSize: 1 })).records[0];
  let result: Record<string, unknown>;

  if (!latest) {
    if (ctx.event === 'create' || !previous) {
      await create(1, recipe, 'original', {});
      await ctx.log('saved the original');
      return { saved: 1 };
    }
    // Edited before history existed: what it said until now is the original.
    latest = await create(1, previous, 'original', {});
  }

  if (sameBody(latest, recipe)) {
    // Nothing new to cook (a retry, or a note on its own): a note lands on the
    // latest edit if it has none.
    if (note && latest.number > 1 && !latest.note) {
      await revisions.record(latest.id).update({ note });
      result = { noted: latest.number };
    } else {
      result = { unchanged: latest.number };
    }
  } else if (
    !note &&
    ctx.actor &&
    latest.number > 1 &&
    latest.author === ctx.actor &&
    Date.parse(ctx.firedAt) - Date.parse(latest.create_time) < COALESCE_MS
  ) {
    await revisions.record(latest.id).update(snapshotPatch(recipe));
    await ctx.log(`folded into revision ${latest.number}`);
    result = { updated: latest.number };
  } else {
    const number = latest.number + 1;
    await create(number, recipe, `edit\n${recipe.update_time}`, {
      ...(note ? { note } : {}),
      ...(ctx.actor ? { author: ctx.actor } : {}),
    });
    await ctx.log(`saved revision ${number}`);
    result = { saved: number };
  }

  // The note has been recorded: clear it from the recipe so it can't attach to
  // a later edit — unless a newer edit has already replaced it.
  if (noteOf(recipe)) {
    const current = await recipeRef.get();
    if (noteOf(current) === noteOf(recipe)) await recipeRef.update({ change_note: null });
  }
  return result;
};

export default handler;
