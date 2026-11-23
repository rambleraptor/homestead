/**
 * The notes stream's motion, checked at the seams where it is wired: a newly
 * arrived note rises into place (and keeps its entrance across re-renders),
 * historical notes stay still on mount, and a leaving note collapses, leaves
 * the accessibility tree, and reports only the end of its own collapse.
 */

import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { NoteRow } from '../components/NoteRow';
import type { Note } from '../types';

function note(overrides: Partial<Note> = {}): Note {
  return {
    id: 'n1',
    path: 'users/u1/notes/n1',
    body: 'Plumber Dave 555-0142 #house',
    written_at: '2026-11-22T18:00:00Z',
    create_time: '2026-11-22T18:00:00Z',
    update_time: '2026-11-22T18:00:00Z',
    ...overrides,
  };
}

function renderRow(props: Partial<React.ComponentProps<typeof NoteRow>> = {}) {
  const { container, rerender } = render(
    <ol>
      <NoteRow
        note={note()}
        onTag={vi.fn()}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
        onDelete={vi.fn()}
        {...props}
      />
    </ol>,
  );
  return {
    row: () => container.querySelector('li') as HTMLElement,
    rerender: (next: Partial<React.ComponentProps<typeof NoteRow>>) =>
      rerender(
        <ol>
          <NoteRow
            note={note()}
            onTag={vi.fn()}
            onUpdate={vi.fn().mockResolvedValue(undefined)}
            onDelete={vi.fn()}
            {...props}
            {...next}
          />
        </ol>,
      ),
  };
}

describe('NoteRow entrance', () => {
  it('stays still on mount when not newly arrived', () => {
    expect(renderRow().row().className).not.toContain('animate-field-rise');
  });

  it('rises into place when newly arrived', () => {
    expect(renderRow({ entering: true }).row().className).toContain('animate-field-rise');
  });

  it('keeps its entrance across re-renders so pending sync clearing does not cut it short', () => {
    const rendered = renderRow({ entering: true, pending: true });
    rendered.rerender({ entering: false, pending: false });
    expect(rendered.row().className).toContain('animate-field-rise');
  });

  it('keeps the row and its body where the specs find them', () => {
    renderRow({ entering: true });
    expect(screen.getByTestId('note-row')).toBeInTheDocument();
    expect(screen.getByTestId('note-body')).toBeInTheDocument();
  });
});

describe('NoteRow exit', () => {
  it('collapses instead of rising when it is on its way out', () => {
    const row = renderRow({ entering: true, exiting: true }).row();
    expect(row.className).toContain('animate-row-collapse');
    expect(row.className).not.toContain('animate-field-rise');
  });

  it('leaves the accessibility tree and the reach of a click on the way out', () => {
    const row = renderRow({ exiting: true }).row();
    expect(row).toHaveAttribute('aria-hidden', 'true');
    expect(row).toHaveAttribute('data-exiting', 'true');
    expect(row.className).toContain('pointer-events-none');
  });

  it('stays an ordinary row otherwise', () => {
    const row = renderRow().row();
    expect(row).not.toHaveAttribute('aria-hidden');
    expect(row).not.toHaveAttribute('data-exiting');
  });

  it('reports the end of its own collapse, and nothing else', () => {
    const onExited = vi.fn();
    const row = renderRow({ exiting: true, onExited }).row();

    fireEvent.animationEnd(row.firstElementChild!, { animationName: 'row-collapse' });
    fireEvent.animationEnd(row, { animationName: 'field-rise' });
    expect(onExited).not.toHaveBeenCalled();

    fireEvent.animationEnd(row, { animationName: 'row-collapse' });
    expect(onExited).toHaveBeenCalledTimes(1);
  });

  it('does not report a collapse it is not playing', () => {
    const onExited = vi.fn();
    const row = renderRow({ onExited }).row();
    fireEvent.animationEnd(row, { animationName: 'row-collapse' });
    expect(onExited).not.toHaveBeenCalled();
  });
});
