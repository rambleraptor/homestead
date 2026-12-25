/**
 * Recipe history: which fields a revision snapshots, and when an edit changed
 * them. Shared by the history sync (server) and the recipe page (SPA).
 */

import type { RecipeBody, RecipeIngredient } from '../types';

/** The fields a revision snapshots — what the recipe says to cook. */
export const HISTORY_FIELDS = [
  'parsed_ingredients',
  'steps',
  'method',
  'prep_time',
  'cook_time',
  'servings',
] as const satisfies readonly (keyof RecipeBody)[];

/**
 * Edits by the same person this close together fold into one revision, so
 * fixing a typo twice doesn't leave three entries. A note always starts a new one.
 */
export const COALESCE_MS = 10 * 60 * 1000;

/** Present-but-empty and absent read the same: `''`, `[]` and null are "unset". */
function normalize(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') return value.trim() === '' ? undefined : value;
  if (Array.isArray(value)) return value.length === 0 ? undefined : value;
  return value;
}

/** The snapshot fields of a record, with unset ones left out. */
export function bodyOf(record: object): RecipeBody {
  const fields = record as Record<string, unknown>;
  const body: Record<string, unknown> = {};
  for (const field of HISTORY_FIELDS) {
    const value = normalize(fields[field]);
    if (value !== undefined) body[field] = value;
  }
  return { parsed_ingredients: [], ...body } as RecipeBody;
}

/** Whether two records say to cook the same thing. */
export function sameBody(a: object, b: object): boolean {
  return JSON.stringify(canonical(bodyOf(a))) === JSON.stringify(canonical(bodyOf(b)));
}

/** Key order can differ between a stored row and a fresh write. */
function canonical(body: RecipeBody): unknown {
  return HISTORY_FIELDS.map((field) => {
    const value = body[field];
    if (field === 'parsed_ingredients') {
      return (value as RecipeIngredient[]).map((ing) =>
        Object.fromEntries(
          Object.entries(ing)
            .filter(([, v]) => normalize(v) !== undefined)
            .sort(([a], [b]) => a.localeCompare(b)),
        ),
      );
    }
    return value ?? null;
  });
}

/** A change note worth keeping: trimmed, and absent when blank. */
export function noteOf(record: object | null | undefined): string | undefined {
  const note = (record as { change_note?: unknown } | null | undefined)?.change_note;
  return typeof note === 'string' && note.trim() ? note.trim() : undefined;
}

/**
 * Whether a recipe write belongs in its history: every create (the original),
 * and an update that changed what it says to cook or brought a new note.
 */
export function isHistoryChange(change: {
  event: string;
  record: Record<string, unknown> | null;
  previous: Record<string, unknown> | null;
}): boolean {
  if (!change.record) return false;
  if (change.event === 'create' || !change.previous) return true;
  if (!sameBody(change.record, change.previous)) return true;
  const note = noteOf(change.record);
  return note !== undefined && note !== noteOf(change.previous);
}

/** A full snapshot for a merge patch: unset fields are cleared, not kept. */
export function snapshotPatch(record: object): Record<string, unknown> {
  const body = bodyOf(record) as unknown as Record<string, unknown>;
  return Object.fromEntries(HISTORY_FIELDS.map((field) => [field, body[field] ?? null]));
}
