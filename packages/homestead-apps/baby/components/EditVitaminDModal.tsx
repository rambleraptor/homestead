/**
 * Edit or remove an existing daily vitamin D dose (optional time given, notes, or delete).
 */

import { useEffect, useState, type FormEvent } from 'react';
import { Trash2 } from 'lucide-react';
import { Button } from '@rambleraptor/homestead-core/shared/components/Button';
import { Input } from '@rambleraptor/homestead-core/shared/components/Input';
import { Modal } from '@rambleraptor/homestead-core/shared/components/Modal';
import { useToast } from '@rambleraptor/homestead-core/shared/components/ToastProvider';
import {
  useCreateVitaminDDose,
  useDeleteVitaminDDose,
  useUpdateVitaminDDose,
} from '../hooks/useBabyMutations';
import type { VitaminDDose } from '../types';
import {
  formatShortDate,
  fromDateAndLocalTime,
  toLocalTimeInput,
  vitaminDRecordId,
} from '../utils/schedule';

export interface EditVitaminDModalProps {
  dose: VitaminDDose | null;
  /** All loaded doses, used to clear any accidental duplicate records on the same date. */
  allDoses?: readonly VitaminDDose[];
  onClose: () => void;
}

export function EditVitaminDModal({ dose, allDoses, onClose }: EditVitaminDModalProps) {
  const updateDose = useUpdateVitaminDDose();
  const deleteDose = useDeleteVitaminDDose();
  const createDose = useCreateVitaminDDose();
  const toast = useToast();

  const [time, setTime] = useState('');
  const [notes, setNotes] = useState('');
  const [timeError, setTimeError] = useState<string | undefined>();

  useEffect(() => {
    if (!dose) return;
    setTime(toLocalTimeInput(dose.administered_at));
    setNotes(dose.notes ?? '');
    setTimeError(undefined);
  }, [dose]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!dose) return;

    const trimmedTime = time.trim();
    let administeredAt: string | null = null;
    if (trimmedTime !== '') {
      const parsed = fromDateAndLocalTime(dose.date, trimmedTime);
      if (!parsed) {
        setTimeError('Enter a valid time');
        return;
      }
      administeredAt = parsed;
    }

    setTimeError(undefined);
    const trimmedNotes = notes.trim();
    try {
      await updateDose.mutateAsync({
        id: dose.id,
        data: {
          administered_at: administeredAt,
          notes: trimmedNotes ? trimmedNotes : null,
        },
      });
      toast.success(`Updated Vitamin D (${formatShortDate(dose.date)})`);
      onClose();
    } catch {
      // Failure toast is handled globally by MutationCache (queryClient.ts).
    }
  };

  const handleDelete = async () => {
    if (!dose) return;
    const { id, date, administered_at, notes: existingNotes } = dose;
    const sameDayIds = Array.from(
      new Set([id, ...(allDoses ?? []).filter((d) => d.date === date).map((d) => d.id)]),
    );
    try {
      await Promise.all(sameDayIds.map((rowId) => deleteDose.mutateAsync(rowId)));
      onClose();
      toast.undo(`Removed Vitamin D (${formatShortDate(date)})`, () => {
        createDose.mutate({
          recordId: vitaminDRecordId(date),
          date,
          ...(administered_at ? { administered_at } : {}),
          ...(existingNotes ? { notes: existingNotes } : {}),
        });
      });
    } catch {
      // Failure toast is handled globally by MutationCache (queryClient.ts).
    }
  };

  const busy = updateDose.isPending || deleteDose.isPending;
  const title = dose ? `Vitamin D · ${formatShortDate(dose.date)}` : 'Edit Vitamin D';

  return (
    <Modal isOpen={dose !== null} onClose={onClose} title={title}>
      {dose && (
        <form
          onSubmit={(e) => void handleSave(e)}
          data-testid="vitamin-d-edit-form"
          className="space-y-4"
          noValidate
        >
          <Input
            id="edit-vitamin-d-time"
            label="Time given (optional)"
            type="time"
            value={time}
            onChange={(e) => {
              setTime(e.target.value);
              if (timeError) setTimeError(undefined);
            }}
            error={timeError}
            data-testid="vitamin-d-edit-time"
          />

          <Input
            id="edit-vitamin-d-notes"
            label="Notes (optional)"
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional note (e.g. in morning bottle)"
            data-testid="vitamin-d-edit-notes"
          />

          <div className="flex items-center justify-between pt-2">
            <Button
              type="button"
              variant="danger"
              size="sm"
              disabled={busy}
              onClick={() => void handleDelete()}
              data-testid="vitamin-d-edit-delete"
            >
              <Trash2 className="w-4 h-4" />
              Remove
            </Button>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={onClose}
                data-testid="vitamin-d-edit-cancel"
              >
                Cancel
              </Button>
              <Button type="submit" disabled={busy} data-testid="vitamin-d-edit-save">
                {updateDose.isPending ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </div>
        </form>
      )}
    </Modal>
  );
}
