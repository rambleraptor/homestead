/**
 * A recipe's history, newest first: each revision's note (or a summary of
 * what it changed), who made it and when, with links to view it or compare it
 * with the recipe as it is now.
 */

import { Link } from 'react-router-dom';
import { formatDate } from '@rambleraptor/homestead-core/shared/utils/dateUtils';
import { useHousehold } from '@rambleraptor/homestead-core/household/useHousehold';
import type { RecipeRevision } from '../../types';
import { diffRecipe, summarizeDiff } from '../../utils/diffRecipe';

interface RecipeHistoryListProps {
  recipeId: string;
  /** Newest first. */
  revisions: RecipeRevision[];
}

export function RecipeHistoryList({ recipeId, revisions }: RecipeHistoryListProps) {
  const { data: household } = useHousehold();
  const nameOf = (author?: string | null) => {
    if (!author) return null;
    const id = author.replace(/^users\//, '');
    return household?.find((m) => m.id === id)?.name ?? null;
  };
  const linkClass = 'text-sm font-medium text-accent-terracotta hover:underline';

  return (
    <ol data-testid="recipe-history" className="divide-y divide-gray-100">
      {revisions.map((rev, i) => {
        const before = revisions[i + 1];
        const isCurrent = i === 0;
        const title =
          rev.number === 1
            ? 'Original'
            : rev.note || (before ? summarizeDiff(diffRecipe(before, rev)) : 'Edited');
        const who = nameOf(rev.author);
        return (
          <li
            key={rev.id}
            data-testid={`recipe-history-${rev.number}`}
            className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3"
          >
            <div className="min-w-0">
              <p className="text-base text-brand-navy">
                <span className="font-semibold tabular-nums text-brand-slate mr-2">#{rev.number}</span>
                {title}
                {isCurrent && (
                  <span className="ml-2 rounded-full bg-bg-pearl px-2 py-0.5 text-xs text-brand-slate">
                    Current
                  </span>
                )}
              </p>
              <p className="text-xs text-text-muted">
                {[who, formatDate(rev.update_time)].filter(Boolean).join(' · ')}
              </p>
            </div>
            {!isCurrent && (
              <div className="flex gap-4">
                <Link
                  to={`/recipes/${recipeId}?rev=${rev.number}`}
                  data-testid={`recipe-history-view-${rev.number}`}
                  className={linkClass}
                >
                  View
                </Link>
                <Link
                  to={`/recipes/${recipeId}?compare=${rev.number}`}
                  data-testid={`recipe-history-compare-${rev.number}`}
                  className={linkClass}
                >
                  Compare with now
                </Link>
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
