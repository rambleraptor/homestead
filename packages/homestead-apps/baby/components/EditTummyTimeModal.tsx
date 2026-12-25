/**
 * Edit or delete an existing tummy time session (minutes, seconds, start time, notes).
 */

import { useEffect, useState, type FormEvent } from 'react';
import { Trash2 } from 'lucide-react';
import { Button } from '@rambleraptor/homestead-core/shared/components/Button';
import { Input } from '@rambleraptor/homestead-core/shared/components/Input';
import { Modal } from '@rambleraptor/homestead-core/shared/components/Modal';
import { useToast } from '@rambleraptor/homestead-core/shared/components/ToastProvider';
import {
  useCreateTummyTimeSession,
  useDeleteTummyTimeSession,
  useUpdateTummyTimeSession,
} from '../hooks/useBabyMutations';
import type { TummyTimeSession } from '../types';
import {
  formatCompactTime,
  formatDurationSeconds,
  fromLocalDateTimeInput,
  toLocalDateTimeInput,
} from '../utils/schedule';

export interface EditTummyTimeModalProps {
  session: TummyTimeSession | null;
  onClose: () => void;
}

export function EditTummyTimeModal({ session, onClose }: EditTummyTimeModalProps) {
  const updateSession = useUpdateTummyTimeSession();
  const deleteSession = useDeleteTummyTimeSession();
  const createSession = useCreateTummyTimeSession();
  const toast = useToast();

  const [minutes, setMinutes] = useState('');
  const [seconds, setSeconds] = useState('');
  const [dateTime, setDateTime] = useState('');
  const [notes, setNotes] = useState('');
  const [durationError, setDurationError] = useState<string | undefined>();
  const [timeError, setTimeError] = useState<string | undefined>();

  useEffect(() => {
    if (!session) return;
    const total = Math.max(0, Math.round(session.duration_seconds));
    setMinutes(String(Math.floor(total / 60)));
    setSeconds(String(total % 60));
    const parsed = new Date(session.started_at);
    setDateTime(Number.isNaN(parsed.getTime()) ? '' : toLocalDateTimeInput(parsed));
    setNotes(session.notes ?? '');
    setDurationError(undefined);
    setTimeError(undefined);
  }, [session]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!session) return;

    const mins = minutes.trim() === '' ? 0 : Number(minutes.trim());
    const secs = seconds.trim() === '' ? 0 : Number(seconds.trim());
    if (!Number.isFinite(mins) || !Number.isFinite(secs) || mins < 0 || secs < 0) {
      setDurationError('Enter valid minutes and seconds');
      return;
    }

    const totalSeconds = Math.round(mins * 60 + secs);
    if (totalSeconds < 1) {
      setDurationError('Duration must be at least 1 second');
      return;
    }

    const startedAt = fromLocalDateTimeInput(dateTime);
    if (!startedAt) {
      setTimeError('Enter a valid start date and time');
      return;
    }

    setDurationError(undefined);
    setTimeError(undefined);

    const trimmedNotes = notes.trim();
    try {
      await updateSession.mutateAsync({
        id: session.id,
        data: {
          started_at: startedAt,
          duration_seconds: totalSeconds,
          notes: trimmedNotes ? trimmedNotes : null,
        },
      });
      toast.success(`Updated tummy time to ${formatDurationSeconds(totalSeconds)}`);
      onClose();
    } catch {
      // Failure toast is handled globally by MutationCache (queryClient.ts).
    }
  };

  const handleDelete = async () => {
    if (!session) return;
    const { id, started_at, duration_seconds, notes: existingNotes } = session;
    try {
      await deleteSession.mutateAsync(id);
      onClose();
      toast.undo(
        `Deleted ${formatDurationSeconds(duration_seconds)} tummy time (${formatCompactTime(
          started_at,
        )})`,
        () => {
          createSession.mutate({
            started_at,
            duration_seconds,
            ...(existingNotes ? { notes: existingNotes } : {}),
          });
        },
      );
    } catch {
      // Failure toast is handled globally by MutationCache (queryClient.ts).
    }
  };

  const busy = updateSession.isPending || deleteSession.isPending;

  return (
    <Modal isOpen={session !== null} onClose={onClose} title="Edit Tummy Time">
      {session && (
        <form
          onSubmit={(e) => void handleSave(e)}
          data-testid="tummy-time-edit-form"
          className="space-y-4"
          noValidate
        >
          <div>
            <div className="grid grid-cols-2 gap-3">
              <Input
                id="edit-tummy-minutes"
                label="Minutes"
                type="number"
                inputMode="numeric"
                min="0"
                step="1"
                value={minutes}
                onChange={(e) => {
                  setMinutes(e.target.value);
                  if (durationError) setDurationError(undefined);
                }}
                data-testid="tummy-time-edit-minutes"
              />
              <Input
                id="edit-tummy-seconds"
                label="Seconds"
                type="number"
                inputMode="numeric"
                min="0"
                step="1"
                value={seconds}
                onChange={(e) => {
                  setSeconds(e.target.value);
                  if (durationError) setDurationError(undefined);
                }}
                data-testid="tummy-time-edit-seconds"
              />
            </div>
            {durationError && <p className="mt-1 text-sm text-red-600">{durationError}</p>}
          </div>

          <Input
            id="edit-tummy-time"
            label="Start Time"
            type="datetime-local"
            value={dateTime}
            onChange={(e) => {
              setDateTime(e.target.value);
              if (timeError) setTimeError(undefined);
            }}
            error={timeError}
            data-testid="tummy-time-edit-time"
          />

          <Input
            id="edit-tummy-notes"
            label="Notes (optional)"
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional note"
            data-testid="tummy-time-edit-notes"
          />

          <div className="flex items-center justify-between pt-2">
            <Button
              type="button"
              variant="danger"
              size="sm"
              disabled={busy}
              onClick={() => void handleDelete()}
              data-testid="tummy-time-edit-delete"
            >
              <Trash2 className="w-4 h-4" />
              Delete
            </Button>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={onClose}
                data-testid="tummy-time-edit-cancel"
              >
                Cancel
              </Button>
              <Button type="submit" disabled={busy} data-testid="tummy-time-edit-save">
                {updateSession.isPending ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </div>
        </form>
      )}
    </Modal>
  );
}
