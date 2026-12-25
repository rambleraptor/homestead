/**
 * "What did you change?" — a small box on the recipe page. Someone describes
 * how they made the recipe differently; the assistant proposes the edited
 * recipe, shown here as a comparison with a change note they can reword, and
 * Save makes it the recipe (the history keeps what it was).
 */

import { useState, type FormEvent } from 'react';
import { Sparkles } from 'lucide-react';
import { useToast } from '@rambleraptor/homestead-core/shared/components/ToastProvider';
import type { Recipe } from '../../types';
import { useProposeEdit, type RecipeEditProposal } from '../../hooks/useProposeEdit';
import { useSaveRecipeBody } from '../../hooks/useSaveRecipeBody';
import { bodyOf, sameBody } from '../../utils/history';
import { RecipeCompare } from './RecipeCompare';

interface RecipeEditBoxProps {
  recipe: Recipe;
}

export function RecipeEditBox({ recipe }: RecipeEditBoxProps) {
  const [text, setText] = useState('');
  const [proposal, setProposal] = useState<RecipeEditProposal | null>(null);
  const [note, setNote] = useState('');
  const propose = useProposeEdit(recipe.id);
  const save = useSaveRecipeBody(recipe.id);
  const toast = useToast();

  const current = bodyOf(recipe);
  const unchanged =
    proposal !== null && sameBody(current, proposal.recipe);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    try {
      const result = await propose.mutateAsync(text.trim());
      setProposal(result);
      setNote(result.note);
    } catch {
      // The mutation's error toast has told them; keep their text to retry.
    }
  };

  const discard = () => {
    setProposal(null);
    setNote('');
  };

  const confirm = async () => {
    if (!proposal) return;
    try {
      await save.mutateAsync({ body: proposal.recipe, note });
      toast.success('Recipe updated — the previous version is in its history');
      setProposal(null);
      setNote('');
      setText('');
    } catch {
      // The mutation's error toast has told them; keep the proposal to retry.
    }
  };

  return (
    <section
      data-testid="recipe-edit-box"
      aria-label="Change this recipe"
      className="rounded-2xl border border-gray-100 bg-surface-white p-4 space-y-3"
    >
      <form onSubmit={submit} className="flex items-end gap-2">
        <label className="flex-1 min-w-0">
          <span className="mb-1 flex items-center gap-1.5 text-sm font-medium text-brand-navy">
            <Sparkles className="w-4 h-4 text-accent-terracotta" />
            What did you change?
          </span>
          <textarea
            data-testid="recipe-edit-box-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            rows={1}
            placeholder="e.g. browned the butter, 3/4 cup sugar, chilled the dough overnight"
            disabled={propose.isPending || proposal !== null}
            className="w-full resize-none rounded-lg border border-gray-200 px-3 py-2 text-base text-brand-navy placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent-terracotta disabled:opacity-60"
          />
        </label>
        {proposal === null && (
          <button
            type="submit"
            data-testid="recipe-edit-box-submit"
            disabled={!text.trim() || propose.isPending}
            className="px-4 py-2 rounded-lg bg-accent-terracotta hover:bg-accent-terracotta-hover text-white font-medium disabled:opacity-50"
          >
            {propose.isPending ? 'Working…' : 'Update'}
          </button>
        )}
      </form>

      {proposal && (
        <div data-testid="recipe-edit-box-proposal" className="space-y-4 border-t border-gray-100 pt-3">
          {proposal.problem && (
            <p role="status" data-testid="recipe-edit-box-problem" className="text-sm text-brand-slate">
              {proposal.problem}
            </p>
          )}
          {unchanged ? (
            !proposal.problem && (
              <p role="status" className="text-sm text-brand-slate">
                Nothing in the recipe needs to change for that.
              </p>
            )
          ) : (
            <>
              <RecipeCompare from={current} to={proposal.recipe} changesOnly data-testid="recipe-edit-box-diff" />
              <label className="block">
                <span className="mb-1 block text-sm font-medium text-brand-navy">Note for the history</span>
                <input
                  data-testid="recipe-edit-box-note"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  className="w-full rounded-lg border border-gray-200 px-3 py-2 text-base text-brand-navy focus:outline-none focus:ring-2 focus:ring-accent-terracotta"
                />
              </label>
            </>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={discard}
              data-testid="recipe-edit-box-discard"
              className="px-4 py-2 rounded-lg border border-gray-200 bg-surface-white hover:bg-bg-pearl text-brand-navy font-medium"
            >
              {unchanged ? 'OK' : 'Discard'}
            </button>
            {!unchanged && (
              <button
                type="button"
                onClick={() => void confirm()}
                disabled={save.isPending}
                data-testid="recipe-edit-box-save"
                className="px-4 py-2 rounded-lg bg-accent-terracotta hover:bg-accent-terracotta-hover text-white font-medium disabled:opacity-50"
              >
                {save.isPending ? 'Saving…' : 'Save'}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
