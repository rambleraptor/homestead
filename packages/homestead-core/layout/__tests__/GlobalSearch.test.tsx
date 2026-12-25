/**
 * Tests for the Cmd+K GlobalSearch palette backed by `GET /api/aep/search`.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { initializeAppRegistry } from '@rambleraptor/homestead-core/apps/registry';
import type { AppConfig } from '@rambleraptor/homestead-core/apps/types';
import { GlobalSearch } from '../GlobalSearch';

const authorizedFetchMock = vi.fn();
vi.mock('../../api/aepbase', () => ({
  aepbase: {
    authorizedFetch: (...args: unknown[]) => authorizedFetchMock(...args),
  },
}));

vi.mock('@rambleraptor/homestead-core/apps/useAppVisibility', () => ({
  useAppVisible: () => () => true,
}));

const testApps: AppConfig[] = [
  {
    id: 'notes',
    name: 'Notes',
    description: 'Personal notes',
    resources: [
      {
        singular: 'note',
        plural: 'notes',
        parents: ['user'],
        fields: { body: { type: 'string' } },
      },
    ],
    web: {
      icon: () => import('lucide-react').then((m) => m.FileText),
      basePath: '/notes',
      routes: [],
    },
  },
  {
    id: 'recipes',
    name: 'Recipes',
    description: 'Family cookbook',
    resources: [
      {
        singular: 'recipe',
        plural: 'recipes',
        fields: { title: { type: 'string' } },
      },
    ],
    web: {
      icon: () => import('lucide-react').then((m) => m.BookOpen),
      basePath: '/recipes',
      routes: [],
    },
  },
];

function LocationProbe() {
  const { pathname } = useLocation();
  return <div data-testid="location">{pathname}</div>;
}

beforeEach(() => {
  initializeAppRegistry(testApps);
  authorizedFetchMock.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('GlobalSearch', () => {
  it('toggles open on Cmd+K / Ctrl+K', () => {
    const onOpenChange = vi.fn();
    render(
      <MemoryRouter>
        <GlobalSearch open={false} onOpenChange={onOpenChange} />
      </MemoryRouter>,
    );

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(onOpenChange).toHaveBeenCalledWith(true);
  });

  it('queries /api/aep/search and navigates to the owning app on selection', async () => {
    authorizedFetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              collection: 'users/notes',
              path: 'users/u1/notes/n1',
              id: 'n1',
              title: 'Sourdough Starter',
              snippet: 'Feed with unbleached rye flour',
              score: 0.92,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const onOpenChange = vi.fn();
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <GlobalSearch open={true} onOpenChange={onOpenChange} />
        <LocationProbe />
      </MemoryRouter>,
    );

    const input = screen.getByTestId('global-search-input');
    fireEvent.change(input, { target: { value: 'rye flour' } });

    await waitFor(() => {
      expect(authorizedFetchMock).toHaveBeenCalledWith(
        '/api/aep/search?q=rye%20flour&max_page_size=15',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });

    const recordBtn = await screen.findByTestId('global-search-record-item');
    expect(recordBtn).toHaveTextContent('Sourdough Starter');
    expect(recordBtn).toHaveTextContent('Notes');

    fireEvent.click(recordBtn);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.getByTestId('location')).toHaveTextContent('/notes');
  });

  it('filters apps locally and ignores Enter during IME composition', () => {
    const onOpenChange = vi.fn();
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <GlobalSearch open={true} onOpenChange={onOpenChange} />
        <LocationProbe />
      </MemoryRouter>,
    );

    const input = screen.getByTestId('global-search-input');
    fireEvent.change(input, { target: { value: 'cookbook' } });

    const appItems = screen.getAllByTestId('global-search-app-item');
    expect(appItems).toHaveLength(1);
    expect(appItems[0]).toHaveTextContent('Recipes');

    // Confirming an IME composition with Enter (keyCode 229) must not navigate.
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('location')).toHaveTextContent('/dashboard');

    // Plain Enter navigates to the active item.
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.getByTestId('location')).toHaveTextContent('/recipes');
  });
});
