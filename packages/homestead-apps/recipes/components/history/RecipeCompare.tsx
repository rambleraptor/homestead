/**
 * Two versions of a recipe compared: removed lines struck through, added ones
 * marked, and an edited line shown once with its changed words highlighted.
 * Used for "Changes" (a revision against now) and for the edit box's preview.
 */

import type { ReactNode } from 'react';
import type { RecipeBody } from '../../types';
import { diffRecipe, type LineChange, type WordPart } from '../../utils/diffRecipe';

interface RecipeCompareProps {
  from: RecipeBody;
  to: RecipeBody;
  /** Lines left unchanged are hidden behind a count when true. */
  changesOnly?: boolean;
  'data-testid'?: string;
}

const removedText = 'line-through decoration-red-500/70 text-text-muted';
const addedText = 'bg-green-100 text-green-900 rounded px-0.5';

function Words({ words }: { words: WordPart[] }) {
  return (
    <>
      {words.map((part, i) =>
        part.kind === 'same' ? (
          <span key={i}>{part.text}</span>
        ) : part.kind === 'removed' ? (
          <del key={i} className={removedText}>
            {part.text}
          </del>
        ) : (
          <ins key={i} className={`no-underline ${addedText}`}>
            {part.text}
          </ins>
        ),
      )}
    </>
  );
}

function Marker({ kind }: { kind: LineChange['kind'] }) {
  const symbol = kind === 'added' ? '+' : kind === 'removed' ? '−' : kind === 'changed' ? '~' : '';
  const label = kind === 'added' ? 'Added' : kind === 'removed' ? 'Removed' : kind === 'changed' ? 'Changed' : '';
  return (
    <span
      aria-hidden={!label}
      className={`w-4 shrink-0 text-center font-semibold ${
        kind === 'added' ? 'text-green-700' : kind === 'removed' ? 'text-red-600' : 'text-amber-600'
      }`}
    >
      {symbol}
      {label && <span className="sr-only">{label}: </span>}
    </span>
  );
}

function ChangeLine({ change, testId, heading }: { change: LineChange; testId: string; heading: string | null }) {
  let body: ReactNode;
  if (change.kind === 'changed') body = <Words words={change.words} />;
  else if (change.kind === 'removed') body = <del className={removedText}>{change.text}</del>;
  else if (change.kind === 'added') body = <ins className={`no-underline ${addedText}`}>{change.text}</ins>;
  else body = change.text;
  return (
    <li data-testid={testId} data-change={change.kind}>
      {heading && (
        <span className="block mt-3 mb-1 text-xs font-semibold uppercase tracking-wider text-brand-slate">
          {heading}
        </span>
      )}
      <span className="flex items-baseline gap-2">
        <Marker kind={change.kind} />
        <span className="min-w-0 whitespace-pre-wrap">{body}</span>
      </span>
    </li>
  );
}

function ChangeList({
  changes,
  changesOnly,
  testId,
}: {
  changes: LineChange[];
  changesOnly: boolean;
  testId: string;
}) {
  const shown = changesOnly ? changes.filter((c) => c.kind !== 'same') : changes;
  const hidden = changes.length - shown.length;
  if (shown.length === 0) {
    return <p className="text-sm text-text-muted">No changes.</p>;
  }
  let lastGroup: string | undefined;
  return (
    <>
      <ul className="space-y-1.5 text-base text-brand-navy">
        {shown.map((change, i) => {
          const heading = change.group && change.group !== lastGroup ? change.group : null;
          lastGroup = change.group;
          return (
            <ChangeLine key={i} change={change} heading={heading} testId={`${testId}-${i}`} />
          );
        })}
      </ul>
      {hidden > 0 && (
        <p className="mt-2 text-xs text-text-muted">
          {hidden} unchanged {hidden === 1 ? 'line' : 'lines'} not shown
        </p>
      )}
    </>
  );
}

export function RecipeCompare({ from, to, changesOnly = false, 'data-testid': testId = 'recipe-compare' }: RecipeCompareProps) {
  const diff = diffRecipe(from, to);

  return (
    <div data-testid={testId} className="space-y-5">
      {diff.count === 0 && (
        <p data-testid={`${testId}-none`} className="text-sm text-text-muted">
          These versions are the same.
        </p>
      )}
      {diff.fields.length > 0 && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
          {diff.fields.map((f) => (
            <div key={f.field} className="contents" data-testid={`${testId}-field-${f.field}`}>
              <dt className="text-text-muted">{f.label}</dt>
              <dd className="text-brand-navy whitespace-pre-wrap">
                {f.from && <del className={removedText}>{f.from}</del>}
                {f.from && f.to && ' → '}
                {f.to && <ins className={`no-underline ${addedText}`}>{f.to}</ins>}
                {!f.to && ' (removed)'}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <section>
        <h3 className="text-base font-display font-semibold text-brand-navy mb-2">Ingredients</h3>
        <ChangeList changes={diff.ingredients} changesOnly={changesOnly} testId={`${testId}-ingredient`} />
      </section>
      <section>
        <h3 className="text-base font-display font-semibold text-brand-navy mb-2">Steps</h3>
        <ChangeList changes={diff.steps} changesOnly={changesOnly} testId={`${testId}-step`} />
      </section>
    </div>
  );
}
