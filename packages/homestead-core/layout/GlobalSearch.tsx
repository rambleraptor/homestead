/**
 * GlobalSearch — household-wide `Cmd+K` / `Ctrl+K` quick-search palette
 * backed by `myhomestead/homestead`'s unified FTS5 + semantic `GET /api/aep/search`
 * plus instant app quick-jump.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FileText, Search, X } from 'lucide-react';
import { aepbase } from '../api/aepbase';
import { getAllApps } from '../apps/registry';
import { AppIcon } from '../apps/lazy';
import { useAppVisible } from '../apps/useAppVisibility';
import type { AppConfig } from '../apps/types';
import { ownerOfCollection } from '../records/owners';

export interface SearchHit {
  collection?: string;
  path?: string;
  id: string;
  title?: string;
  snippet?: string;
  score?: number;
}

interface GlobalSearchProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface SearchActionItem {
  key: string;
  kind: 'app' | 'record';
  title: string;
  subtitle?: string;
  badge?: string;
  icon?: NonNullable<AppConfig['web']>['icon'];
  to: string;
}

function flattenWebApps(apps: AppConfig[]): AppConfig[] {
  const out: AppConfig[] = [];
  const visit = (app: AppConfig) => {
    if (app.web && app.web.showInNav !== false) {
      out.push(app);
    }
    for (const child of app.children ?? []) {
      visit(child);
    }
  };
  for (const app of apps) visit(app);
  return out;
}

function leafCollection(collectionOrPath?: string): string {
  if (!collectionOrPath) return '';
  const parts = collectionOrPath.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

function collectionFromPath(path?: string): string {
  if (!path) return '';
  const parts = path.split('/').filter(Boolean);
  // AEP paths alternate collection/id(/collection/id), so the last even-indexed segment is the leaf collection.
  if (parts.length >= 2) {
    return parts[parts.length - 2] ?? '';
  }
  return parts[0] ?? '';
}

const DEBOUNCE_MS = 180;

export function GlobalSearch({ open, onOpenChange }: GlobalSearchProps) {
  const navigate = useNavigate();
  const isVisible = useAppVisible();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const inputId = useId();
  const listboxId = useId();

  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  // Global Cmd+K / Ctrl+K shortcut to toggle search.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        if (event.defaultPrevented) return;
        event.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  // Sync React `open` state with the native `<dialog>` top-layer modal.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal();
        } else {
          dialog.setAttribute('open', '');
        }
      }
      // Focus the search input immediately on open.
      inputRef.current?.focus();
    } else if (dialog.open) {
      if (typeof dialog.close === 'function') {
        dialog.close();
      } else {
        dialog.removeAttribute('open');
      }
    }
  }, [open]);

  // Sync native close (Esc, backdrop click via `closedby="any"`) back to React state.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const onClose = () => {
      dialog.returnValue = '';
      onOpenChange(false);
    };
    dialog.addEventListener('close', onClose);
    return () => dialog.removeEventListener('close', onClose);
  }, [onOpenChange]);

  // Progressive enhancement fallback for light-dismiss when `closedBy` is unsupported (e.g. Safari).
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype) {
      return;
    }
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        if (typeof dialog.close === 'function') dialog.close();
        else onOpenChange(false);
      }
      pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, [onOpenChange]);

  // Reset search state when closed.
  useEffect(() => {
    if (!open) {
      setQuery('');
      setHits([]);
      setLoading(false);
      setError(null);
      setActiveIndex(0);
    }
  }, [open]);

  // Query `GET /api/aep/search` (debounced + abortable) whenever the dialog is open with a non-empty query.
  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setHits([]);
      setLoading(false);
      setError(null);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);

    const timer = setTimeout(async () => {
      try {
        const res = await aepbase.authorizedFetch(
          `/api/aep/search?q=${encodeURIComponent(trimmed)}&max_page_size=15`,
          { signal: controller.signal },
        );
        if (!res.ok) {
          throw new Error(`Search failed (${res.status})`);
        }
        const data = (await res.json()) as { results?: SearchHit[] };
        if (!controller.signal.aborted) {
          setHits(data.results ?? []);
          setLoading(false);
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setHits([]);
        setError(err instanceof Error ? err.message : 'Search failed');
        setLoading(false);
      }
    }, DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, query]);

  const matchingApps = useMemo<SearchActionItem[]>(() => {
    if (!open) return [];
    let visible: AppConfig[];
    try {
      visible = flattenWebApps(getAllApps()).filter(isVisible);
    } catch {
      return [];
    }
    const q = query.trim().toLowerCase();
    const filtered = q
      ? visible.filter(
          (app) =>
            app.name.toLowerCase().includes(q) ||
            (app.description ?? '').toLowerCase().includes(q) ||
            app.id.toLowerCase().includes(q),
        )
      : visible.slice(0, 6);
    return filtered.slice(0, 6).map((app) => ({
      key: `app:${app.id}`,
      kind: 'app',
      title: app.name,
      subtitle: app.description,
      badge: 'App',
      icon: app.web?.icon,
      to: app.web!.basePath,
    }));
  }, [open, query, isVisible]);

  const recordItems = useMemo<SearchActionItem[]>(() => {
    if (!open) return [];
    return hits.map((hit) => {
      const plural =
        leafCollection(hit.collection) || collectionFromPath(hit.path);
      const owner = plural ? ownerOfCollection(plural) : undefined;
      const app = owner?.app;
      const basePath = app?.web?.basePath ?? '/dashboard';
      return {
        key: `rec:${hit.path ?? `${plural}/${hit.id}`}`,
        kind: 'record',
        title: hit.title?.trim() || `${(owner?.def.singular ?? plural) || 'Record'} ${hit.id}`,
        subtitle: hit.snippet?.trim() || undefined,
        badge: app?.name ?? plural,
        icon: app?.web?.icon,
        to: basePath,
      };
    });
  }, [open, hits]);

  const allItems = useMemo(
    () => [...recordItems, ...matchingApps],
    [recordItems, matchingApps],
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [query, hits.length]);

  const selectItem = useCallback(
    (item: SearchActionItem) => {
      onOpenChange(false);
      navigate(item.to);
    },
    [navigate, onOpenChange],
  );

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((idx) => (allItems.length > 0 ? (idx + 1) % allItems.length : 0));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((idx) =>
        allItems.length > 0 ? (idx - 1 + allItems.length) % allItems.length : 0,
      );
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      // IME-safe Enter guard (incl. Safari WebKit bug 165004 keyCode 229 fallback).
      if (event.nativeEvent.isComposing || event.keyCode === 229) {
        return;
      }
      const chosen = allItems[activeIndex];
      if (chosen) selectItem(chosen);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      data-testid="global-search-dialog"
      {...({ closedby: 'any' } as Record<string, string>)}
      className="m-auto mt-[12vh] w-[min(92vw,38rem)] rounded-2xl border border-gray-200 bg-surface-white p-0 shadow-2xl open:flex open:flex-col backdrop:bg-black/40"
    >
      <h1 id={titleId} className="sr-only">
        Search Homestead
      </h1>

      {/* Search bar */}
      <div className="flex items-center gap-3 border-b border-gray-100 px-4 py-3">
        <Search className="h-5 w-5 shrink-0 text-text-muted" aria-hidden="true" />
        <label htmlFor={inputId} className="sr-only">
          Search apps, notes, recipes, documents, and records
        </label>
        <input
          ref={inputRef}
          id={inputId}
          type="search"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleInputKeyDown}
          placeholder="Search notes, recipes, documents, apps…"
          role="combobox"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-activedescendant={allItems[activeIndex]?.key}
          data-testid="global-search-input"
          className="flex-1 bg-transparent text-base text-brand-navy placeholder:text-text-muted focus:outline-none"
        />
        <button
          type="button"
          onClick={() => onOpenChange(false)}
          aria-label="Close search"
          className="rounded-lg p-1 text-text-muted hover:bg-bg-pearl hover:text-brand-navy transition-colors"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {/* Results list */}
      <div
        id={listboxId}
        role="listbox"
        className="max-h-[60vh] overflow-y-auto p-2"
        data-testid="global-search-results"
      >
        {error && (
          <p className="px-3 py-4 text-center text-sm text-red-600" role="alert">
            {error}
          </p>
        )}

        {!error && loading && recordItems.length === 0 && (
          <p className="px-3 py-4 text-center text-sm text-text-muted">Searching…</p>
        )}

        {!error && !loading && query.trim() && allItems.length === 0 && (
          <p className="px-3 py-6 text-center text-sm text-text-muted">
            No matching records or apps for &ldquo;{query.trim()}&rdquo;.
          </p>
        )}

        {recordItems.length > 0 && (
          <div className="mb-2">
            <div className="px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-text-muted">
              Records
            </div>
            {recordItems.map((item, idx) => {
              const selected = idx === activeIndex;
              return (
                <button
                  key={item.key}
                  id={item.key}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => selectItem(item)}
                  data-testid="global-search-record-item"
                  className={`flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${
                    selected ? 'bg-accent-terracotta/10 text-brand-navy' : 'hover:bg-bg-pearl'
                  }`}
                >
                  {item.icon ? (
                    <AppIcon
                      icon={item.icon}
                      className="mt-0.5 h-4 w-4 shrink-0 text-accent-terracotta"
                    />
                  ) : (
                    <FileText
                      className="mt-0.5 h-4 w-4 shrink-0 text-text-muted"
                      aria-hidden="true"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium text-brand-navy">{item.title}</span>
                      {item.badge && (
                        <span className="shrink-0 rounded-full bg-bg-pearl px-2 py-0.5 text-[11px] font-medium text-brand-slate">
                          {item.badge}
                        </span>
                      )}
                    </div>
                    {item.subtitle && (
                      <p className="mt-0.5 line-clamp-2 text-xs text-text-muted">
                        {item.subtitle}
                      </p>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {matchingApps.length > 0 && (
          <div>
            <div className="px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-text-muted">
              {query.trim() ? 'Apps' : 'Quick jump'}
            </div>
            {matchingApps.map((item, offset) => {
              const idx = recordItems.length + offset;
              const selected = idx === activeIndex;
              return (
                <button
                  key={item.key}
                  id={item.key}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => selectItem(item)}
                  data-testid="global-search-app-item"
                  className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                    selected ? 'bg-accent-terracotta/10 text-brand-navy' : 'hover:bg-bg-pearl'
                  }`}
                >
                  {item.icon && (
                    <AppIcon
                      icon={item.icon}
                      className="h-4 w-4 shrink-0 text-brand-navy"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <span className="font-medium text-brand-navy">{item.title}</span>
                    {item.subtitle && (
                      <p className="truncate text-xs text-text-muted">{item.subtitle}</p>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Footer hints */}
      <div className="flex items-center justify-between border-t border-gray-100 px-4 py-2 text-xs text-text-muted">
        <span>↑↓ to navigate · Enter to open · Esc to close</span>
        <kbd className="rounded border border-gray-200 bg-bg-pearl px-1.5 py-0.5 font-sans text-[11px]">
          ⌘K
        </kbd>
      </div>
    </dialog>
  );
}
