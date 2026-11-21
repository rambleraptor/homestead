/**
 * Replace what a recipe says to cook — a proposal from the edit box, or an
 * older revision being restored — with a change note for its history. Fields
 * the new body leaves unset are cleared, not kept.
 */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@rambleraptor/homestead-core/api/queryClient';
import { aepbase } from '@rambleraptor/homestead-core/api/aepbase';
import { RECIPES } from '../resources';
import type { Recipe, RecipeBody } from '../types';
import { snapshotPatch } from '../utils/history';

export function useSaveRecipeBody(recipeId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ body, note }: { body: RecipeBody; note?: string }) =>
      aepbase.update<Recipe>(RECIPES, recipeId, {
        ...snapshotPatch(body),
        ...(note?.trim() ? { change_note: note.trim() } : {}),
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.app('recipes').all() }),
  });
}
