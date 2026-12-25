/**
 * Recipe View (Cooking Mode)
 *
 * Read-only presentation of a single recipe optimized for reading while
 * cooking — the whole recipe (ingredients + method) is visible at once on
 * large screens and stacks cleanly on small ones. Editing has its own
 * address (`/recipes/:id/edit`, see `RecipeFormRoute`); this page links to it.
 */

import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ChefHat,
  Clock,
  CookingPot,
  ExternalLink,
  History,
  Pencil,
  ShoppingCart,
  Users,
} from 'lucide-react';
import { QueryError } from '@rambleraptor/homestead-core/shared/components/QueryError';
import { SkeletonPage } from '@rambleraptor/homestead-core/shared/components/Skeleton';
import { viewTransitionName } from '@rambleraptor/homestead-core/shared/motion/viewTransition';
import { useRecipe } from '../hooks/useRecipe';
import { useAddIngredientsToGroceryList } from '../hooks/useAddIngredientsToGroceryList';
import { RecipeImage } from './RecipeImage';
import { RecipeIngredients } from './RecipeIngredients';
import { RecipeSteps } from './RecipeSteps';
import { RecipeTags } from './RecipeTags';
import { AddToCookbookMenu } from './cookbooks/AddToCookbookMenu';
import { CookbookChips } from './cookbooks/CookbookChips';
import { isWakeLockSupported, useWakeLock } from '../hooks/useWakeLock';
import { PageHeader } from '@rambleraptor/homestead-core/shared/components/PageHeader';
import { useToast } from '@rambleraptor/homestead-core/shared/components/ToastProvider';
import { useAiConfigured } from '@rambleraptor/homestead-core/chat/hooks/useAiConfigured';
import { formatDate } from '@rambleraptor/homestead-core/shared/utils/dateUtils';
import { useRecipeRevisions } from '../hooks/useRecipeRevisions';
import { useSaveRecipeBody } from '../hooks/useSaveRecipeBody';
import type { RecipeBody, RecipeRevision } from '../types';
import { RecipeCompare } from './history/RecipeCompare';
import { RecipeEditBox } from './history/RecipeEditBox';
import { RecipeHistoryList } from './history/RecipeHistoryList';

interface RecipeViewProps {
  recipeId: string;
}

export function RecipeView({ recipeId }: RecipeViewProps) {
  const [cookMode, setCookMode] = useState(false);
  const [checkedIngredients, setCheckedIngredients] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  const [currentStep, setCurrentStep] = useState<number | null>(null);
  const { data: recipe, isLoading, isError, error, refetch } = useRecipe(recipeId);
  const { addIngredients, isPending: isAddingToGroceries } =
    useAddIngredientsToGroceryList();
  const toast = useToast();
  const wakeLock = useWakeLock(cookMode, (err) => toast.error(err));
  const navigate = useNavigate();
  const aiConfigured = useAiConfigured();
  const revisionsQuery = useRecipeRevisions(recipeId);
  const restore = useSaveRecipeBody(recipeId);

  // What the page shows, from the address: the recipe as it is now (default),
  // an older version (`?rev=2`), that version compared with now
  // (`?compare=2`), or the history (`?history`).
  const [params] = useSearchParams();
  const revParam = Number(params.get('rev')) || null;
  const compareParam = Number(params.get('compare')) || null;
  const showHistory = params.has('history');
  const revisions = revisionsQuery.data ?? [];
  const latest: RecipeRevision | undefined = revisions[0];
  const findRevision = (n: number | null) => (n ? revisions.find((r) => r.number === n) : undefined);
  // The newest revision *is* the recipe as it is now.
  const viewing = revParam && revParam !== latest?.number ? findRevision(revParam) : undefined;
  const comparing = findRevision(compareParam);
  const historyMode = Boolean((revParam && revParam !== latest?.number) || compareParam || showHistory);

  const toggleCookMode = () => {
    // Leaving cook mode clears your place, so the next cook starts fresh.
    if (cookMode) {
      setCheckedIngredients(new Set());
      setCurrentStep(null);
    }
    setCookMode(!cookMode);
  };

  const toggleIngredient = (index: number) => {
    setCheckedIngredients((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  if (isLoading) {
    return (
      <SkeletonPage
        body="list"
        bodyCount={6}
        label="Loading recipe"
        data-testid="recipe-loading"
      />
    );
  }

  if (isError || !recipe) {
    return (
      <div className="space-y-4">
        <Link
          to="/recipes"
          className="inline-flex items-center gap-1 text-sm text-brand-slate hover:text-brand-navy"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to recipes
        </Link>
        <QueryError
          error={isError ? error : 'It may have been deleted, or the link is wrong.'}
          onRetry={isError ? () => void refetch() : undefined}
          title={isError ? 'Failed to load recipe' : 'Recipe not found'}
          data-testid="recipe-error"
        />
      </div>
    );
  }

  // An older version reads and cooks like the recipe itself.
  const shown: RecipeBody = viewing ?? recipe;
  const ingredients = shown.parsed_ingredients ?? [];
  const steps = shown.steps ?? [];
  const sourceHref = toHref(recipe.source_pointer);
  const recipeHref = `/recipes/${recipeId}`;
  const showBody = !compareParam && !showHistory && (!revParam || viewing || revParam === latest?.number);
  // The history and a comparison aren't one version: no times or servings above them.
  const hasMeta =
    showBody &&
    Boolean(shown.prep_time || shown.cook_time || shown.servings || recipe.tags?.length);

  const handleRestore = async (rev: RecipeRevision) => {
    try {
      await restore.mutateAsync({
        body: rev,
        note: rev.number === 1 ? 'Restored the original' : `Restored revision #${rev.number}`,
      });
      toast.success(`Restored ${rev.number === 1 ? 'the original' : `revision #${rev.number}`}`);
      void navigate(recipeHref);
    } catch {
      // The mutation's error toast has told them; stay on the version.
    }
  };

  const handleAddToGroceries = () => {
    const { added, skipped } = addIngredients(ingredients);
    if (added === 0) {
      toast.info('All ingredients are already on your grocery list');
      return;
    }
    const noun = added === 1 ? 'ingredient' : 'ingredients';
    const skippedSuffix = skipped > 0 ? `, skipped ${skipped} already on the list` : '';
    toast.success(`Added ${added} ${noun} to grocery list${skippedSuffix}`);
  };

  return (
    <div className="space-y-6">
      <Link
        to="/recipes"
        className="inline-flex items-center gap-1 text-sm text-brand-slate hover:text-brand-navy"
        data-testid="recipe-view-back"
      >
        <ArrowLeft className="w-4 h-4" />
        Back to recipes
      </Link>

      <PageHeader
        title={recipe.title}
        subtitle={
          sourceHref ? (
            <a
              href={sourceHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-text-muted hover:text-brand-navy break-all"
            >
              {recipe.source_pointer}
              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
            </a>
          ) : (
            recipe.source_pointer
          )
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={toggleCookMode}
              aria-pressed={cookMode}
              data-testid="recipe-view-cook-mode"
              className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium font-body transition-colors shadow-sm border ${
                cookMode
                  ? 'bg-accent-terracotta hover:bg-accent-terracotta-hover text-white border-accent-terracotta'
                  : 'bg-surface-white hover:bg-bg-pearl text-brand-navy border-gray-200'
              }`}
            >
              <CookingPot className="w-4 h-4" />
              {cookMode ? 'Exit cook mode' : 'Cook mode'}
            </button>
            <button
              onClick={handleAddToGroceries}
              disabled={ingredients.length === 0 || isAddingToGroceries}
              data-testid="recipe-view-add-to-groceries"
              className="flex items-center gap-2 px-4 py-2 bg-surface-white hover:bg-bg-pearl text-brand-navy rounded-lg font-medium font-body transition-colors shadow-sm border border-gray-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <ShoppingCart className="w-4 h-4" />
              Add to grocery list
            </button>
            <AddToCookbookMenu recipe={recipe} />
            <Link
              to={`/recipes/${recipeId}/edit`}
              data-testid="recipe-view-edit"
              className="flex items-center gap-2 px-4 py-2 bg-surface-white hover:bg-bg-pearl text-brand-navy rounded-lg font-medium font-body transition-colors shadow-sm border border-gray-200"
            >
              <Pencil className="w-4 h-4" />
              Edit
            </Link>
          </div>
        }
      />

      {cookMode && (
        <div
          role="status"
          data-testid="recipe-view-cook-mode-banner"
          className="rounded-lg border border-accent-terracotta/40 bg-bg-pearl px-4 py-3 text-sm text-brand-navy"
        >
          Cook mode is on
          {wakeLock === 'held'
            ? ' — your screen will stay awake. '
            : !isWakeLockSupported() || wakeLock === 'failed'
              ? ", but your screen can't be kept awake. "
              : '. '}
          Tap ingredients to check them off and tap a step to mark your place.
        </div>
      )}

      <HistoryBar
        recipeHref={recipeHref}
        latest={latest}
        count={revisions.length}
        loading={revisionsQuery.isLoading && historyMode}
        error={revisionsQuery.isError ? revisionsQuery.error : null}
        onRetry={() => void revisionsQuery.refetch()}
        viewing={viewing}
        comparing={comparing}
        compareParam={compareParam}
        revParam={revParam}
        showHistory={showHistory}
        restoring={restore.isPending}
        onRestore={(rev) => void handleRestore(rev)}
      />

      {!historyMode && !cookMode && aiConfigured === true && <RecipeEditBox recipe={recipe} />}

      {recipe.image && !cookMode && !historyMode && (
        <RecipeImage
          recipe={recipe}
          alt={recipe.title}
          style={viewTransitionName('recipe', recipe.id)}
          className="w-full max-h-96 object-cover rounded-lg border border-gray-200"
        />
      )}

      <CookbookChips recipeId={recipeId} label="In" className="text-sm" />

      {hasMeta && (
        <div
          data-testid="recipe-view-meta"
          className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-brand-slate"
        >
          {shown.prep_time && (
            <span className="inline-flex items-center gap-1.5">
              <Clock className="w-4 h-4 text-text-muted" />
              <span className="text-text-muted">Prep:</span>
              <span className="font-medium text-brand-navy">{shown.prep_time}</span>
            </span>
          )}
          {shown.cook_time && (
            <span className="inline-flex items-center gap-1.5">
              <ChefHat className="w-4 h-4 text-text-muted" />
              <span className="text-text-muted">Cook:</span>
              <span className="font-medium text-brand-navy">{shown.cook_time}</span>
            </span>
          )}
          {shown.servings && (
            <span className="inline-flex items-center gap-1.5">
              <Users className="w-4 h-4 text-text-muted" />
              <span className="text-text-muted">Serves:</span>
              <span className="font-medium text-brand-navy">{shown.servings}</span>
            </span>
          )}
          <RecipeTags tags={recipe.tags} />
        </div>
      )}

      {showHistory && revisions.length > 0 && (
        <section className="bg-surface-white rounded-2xl border border-gray-100 p-5">
          <RecipeHistoryList recipeId={recipeId} revisions={revisions} />
        </section>
      )}

      {comparing && (
        <section className="bg-surface-white rounded-2xl border border-gray-100 p-5">
          <RecipeCompare from={comparing} to={recipe} />
        </section>
      )}

      {showBody && (
      <div
        data-testid="recipe-view"
        className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-6"
      >
        <section
          aria-labelledby="ingredients-heading"
          className="bg-surface-white rounded-2xl border border-gray-100 p-5 lg:sticky lg:top-4 lg:self-start"
        >
          <h2
            id="ingredients-heading"
            className="text-xl font-display font-semibold text-brand-navy mb-3"
          >
            Ingredients
          </h2>
          <RecipeIngredients
            ingredients={ingredients}
            cookMode={cookMode}
            checked={checkedIngredients}
            onToggle={toggleIngredient}
          />
        </section>

        <section
          aria-labelledby="method-heading"
          className="bg-surface-white rounded-2xl border border-gray-100 p-5 space-y-6"
        >
          <div>
            <h2
              id="method-heading"
              className="text-xl font-display font-semibold text-brand-navy mb-5"
            >
              Steps
            </h2>
            <RecipeSteps
              steps={steps}
              cookMode={cookMode}
              currentStep={currentStep}
              onSelectStep={setCurrentStep}
            />
          </div>

          {shown.method && (
            <div>
              <h3 className="text-base font-display font-semibold text-brand-navy mb-2">
                Notes
              </h3>
              <div
                data-testid="recipe-view-method"
                className="whitespace-pre-wrap font-body text-base leading-relaxed text-brand-navy"
              >
                {shown.method}
              </div>
            </div>
          )}
        </section>
      </div>
      )}
    </div>
  );
}

interface HistoryBarProps {
  recipeHref: string;
  latest: RecipeRevision | undefined;
  count: number;
  loading: boolean;
  error: Error | null;
  onRetry: () => void;
  viewing: RecipeRevision | undefined;
  comparing: RecipeRevision | undefined;
  compareParam: number | null;
  revParam: number | null;
  showHistory: boolean;
  restoring: boolean;
  onRestore: (rev: RecipeRevision) => void;
}

/** Which version is on screen, and the way to the others. */
function HistoryBar({
  recipeHref,
  latest,
  count,
  loading,
  error,
  onRetry,
  viewing,
  comparing,
  compareParam,
  revParam,
  showHistory,
  restoring,
  onRestore,
}: HistoryBarProps) {
  const link = 'text-sm font-medium text-accent-terracotta hover:underline';
  const back = (
    <Link to={recipeHref} data-testid="recipe-history-back" className={link}>
      Back to our way
    </Link>
  );
  const label = (rev: RecipeRevision) =>
    rev.number === 1 ? 'the original' : `revision #${rev.number}`;

  if (error) {
    return (
      <QueryError
        error={error}
        onRetry={onRetry}
        title="Couldn't load this recipe's history"
        data-testid="recipe-history-error"
      />
    );
  }
  if (loading) {
    return <p className="text-sm text-text-muted">Loading history…</p>;
  }

  const bar = 'flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-4 py-3 text-sm';

  if (viewing) {
    return (
      <div role="status" data-testid="recipe-history-viewing" className={`${bar} border-amber-300 bg-amber-50 text-brand-navy`}>
        <span className="mr-auto">
          Viewing <strong>{label(viewing)}</strong> from {formatDate(viewing.update_time)}
        </span>
        <Link to={`${recipeHref}?compare=${viewing.number}`} data-testid="recipe-history-viewing-compare" className={link}>
          Compare with now
        </Link>
        <button
          type="button"
          onClick={() => onRestore(viewing)}
          disabled={restoring}
          data-testid="recipe-history-restore"
          className={`${link} disabled:opacity-50`}
        >
          {restoring ? 'Restoring…' : 'Restore this version'}
        </button>
        {back}
      </div>
    );
  }

  if (compareParam || showHistory || revParam) {
    const missing = (compareParam && !comparing) || (revParam && !viewing && revParam !== latest?.number);
    return (
      <div data-testid="recipe-history-heading" className={`${bar} border-gray-200 bg-surface-white text-brand-navy`}>
        <span className="mr-auto">
          {missing ? (
            "That version isn't in this recipe's history."
          ) : comparing ? (
            <>
              Changes from <strong>{label(comparing)}</strong> to now
            </>
          ) : (
            <strong>History</strong>
          )}
        </span>
        {comparing && (
          <Link to={`${recipeHref}?rev=${comparing.number}`} className={link}>
            View {label(comparing)}
          </Link>
        )}
        {!showHistory && count > 1 && (
          <Link to={`${recipeHref}?history`} className={link}>
            History
          </Link>
        )}
        {back}
      </div>
    );
  }

  // The recipe as it is now: worth a line only once it has been changed.
  if (!latest || count < 2) return null;
  return (
    <div data-testid="recipe-history-bar" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-brand-slate">
      <span className="mr-auto inline-flex items-center gap-1.5">
        <History className="w-4 h-4 text-text-muted" />
        Our way · revision #{latest.number} · {formatDate(latest.update_time)}
      </span>
      <Link to={`${recipeHref}?rev=1`} data-testid="recipe-history-original" className={link}>
        Original
      </Link>
      <Link to={`${recipeHref}?compare=1`} data-testid="recipe-history-changes" className={link}>
        Changes
      </Link>
      <Link to={`${recipeHref}?history`} data-testid="recipe-history-open" className={link}>
        History
      </Link>
    </div>
  );
}

function toHref(source?: string): string | null {
  if (!source) return null;
  try {
    const url = new URL(source);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return url.toString();
    }
  } catch {
    // not a URL, fall through
  }
  return null;
}
