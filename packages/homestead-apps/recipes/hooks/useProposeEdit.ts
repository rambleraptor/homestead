/**
 * The recipe page's edit box: `recipes/{id}:propose-edit` turns "what we did
 * differently" into a proposed recipe and a change note. Saves nothing — the
 * proposal is shown as a diff and saved with {@link useSaveRecipeBody}.
 */

import { useMutation } from '@tanstack/react-query';
import { aepbase } from '@rambleraptor/homestead-core/api/aepbase';
import { RECIPES } from '../resources';
import type { RecipeBody } from '../types';

export interface RecipeEditProposal {
  recipe: RecipeBody;
  note: string;
  /** Set when the model couldn't find a change to make. */
  problem: string | null;
}

export function useProposeEdit(recipeId: string) {
  return useMutation({
    mutationFn: (text: string) =>
      aepbase.customMethod<RecipeEditProposal>(RECIPES, 'propose-edit', { text }, { id: recipeId }),
  });
}
