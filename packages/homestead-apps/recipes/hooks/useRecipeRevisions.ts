/**
 * A recipe's history (`recipes/{id}/revisions`), newest first.
 *
 * Revisions are written by the history sync just after an edit commits, so
 * this listens on the change feed for them rather than relying on the edit's
 * own refetch, which can land before the revision does.
 */

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@rambleraptor/homestead-core/api/queryClient';
import { aepbase } from '@rambleraptor/homestead-core/api/aepbase';
import { useResourceEvents } from '@rambleraptor/homestead-core/api/remoteChanges';
import { RECIPES, RECIPE_REVISIONS } from '../resources';
import type { RecipeRevision } from '../types';

export const revisionsKey = (recipeId: string) =>
  [...queryKeys.app('recipes').all(), 'revisions', recipeId] as const;

export function useRecipeRevisions(recipeId: string | null) {
  const queryClient = useQueryClient();

  useResourceEvents(
    'recipe-revision',
    (change) => {
      if (recipeId && change.path.startsWith(`${RECIPES}/${recipeId}/`)) {
        void queryClient.invalidateQueries({ queryKey: revisionsKey(recipeId) });
      }
    },
    { enabled: !!recipeId },
  );

  return useQuery({
    queryKey: revisionsKey(recipeId ?? ''),
    queryFn: () =>
      aepbase.list<RecipeRevision>(RECIPE_REVISIONS, {
        parent: [RECIPES, recipeId!],
        orderBy: '-number',
      }),
    enabled: !!recipeId,
  });
}
