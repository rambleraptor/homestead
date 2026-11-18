/**
 * The question put to the Gemini Decisions API about a grocery item: which
 * section of the store is it shelved in? Shared by the pass over the whole
 * list (`methods/categorize.ts`) and the sync that shelves each item as it is
 * added (`syncs/shelve.ts`), so both ask the same thing.
 */

import type { ChoiceQuestion } from '@rambleraptor/homestead-core/server/ai/decisions';
import { STORE_SECTIONS } from './sections';

/** What every question has in common (the API's required shared input). */
export const SHELVING_INPUT = "Items on a household's grocery shopping list.";

const CRITERIA = Object.fromEntries(STORE_SECTIONS.map((s) => [s.id, s.description]));
/** Item names are short; a pasted essay shouldn't become the question. */
const MAX_NAME_LENGTH = 200;

export function sectionQuestion(name: string): ChoiceQuestion {
  return {
    instructions:
      'Which section of a grocery store would a shopper find this shopping-list item in? ' +
      `Ignore any quantity. The item: ${JSON.stringify(name.slice(0, MAX_NAME_LENGTH))}`,
    criteria: CRITERIA,
  };
}
