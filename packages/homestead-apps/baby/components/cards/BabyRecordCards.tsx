/**
 * Record cards for `feeding-session` and `pumping-session` (`AppConfig.records`),
 * rendered in assistant replies and change toasts.
 */

import { Link } from 'react-router-dom';
import { Droplets, Milk, Sun, Timer } from 'lucide-react';
import type { RecordCardProps } from '@rambleraptor/homestead-core/apps/types';
import { useCardRecord } from '@rambleraptor/homestead-core/records/useCardRecord';
import { RecordTitleLine } from '@rambleraptor/homestead-core/records/components/RecordCard';
import { QueryError } from '@rambleraptor/homestead-core/shared/components/QueryError';
import { Button } from '@rambleraptor/homestead-core/shared/components/ui/button';
import { cn } from '@rambleraptor/homestead-core/shared/lib/utils';
import {
  BABY_TIMERS,
  FEEDING_SESSIONS,
  PUMPING_SESSIONS,
  TUMMY_TIME_SESSIONS,
  VITAMIN_D_DOSES,
} from '../../resources';
import type {
  BabyTimer,
  FeedingSession,
  PumpingSession,
  TummyTimeSession,
  VitaminDDose,
  VolumeStatus,
  VolumeUnit,
} from '../../types';
import {
  formatDurationSeconds,
  formatReadableTime,
  formatShortDate,
  formatVolume,
  localDateKey,
  unitLabel,
} from '../../utils/schedule';

function EntryCardBody({
  kind,
  at,
  volume,
  unit,
  volumeStatus,
  durationMinutes,
  breastMinutes,
  bottleVolume,
  breastVolume,
  notes,
  deleted,
  size,
}: {
  kind: 'feeding' | 'pumping';
  at: string;
  volume: number;
  unit: VolumeUnit;
  volumeStatus: VolumeStatus;
  durationMinutes?: number;
  breastMinutes?: number;
  bottleVolume?: number;
  breastVolume?: number;
  notes?: string;
  deleted: boolean;
  size: 'row' | 'card';
}) {
  const Icon = kind === 'feeding' ? Milk : Droplets;
  const dateLabel = formatShortDate(localDateKey(at));
  const timeLabel = formatReadableTime(at);
  const label = kind === 'feeding' ? 'feed' : 'pump';
  const details: string[] = [];
  if (volumeStatus === 'recorded' && breastVolume != null && breastVolume > 0) {
    if (bottleVolume != null && bottleVolume > 0) {
      details.push(`${formatVolume(bottleVolume)} bottle + ${formatVolume(breastVolume)} breast`);
    } else {
      details.push('breast');
    }
  }
  if (breastMinutes != null && breastMinutes > 0) {
    details.push(`${breastMinutes}m breast`);
  }
  if (durationMinutes != null && durationMinutes > 0 && !(breastMinutes && breastMinutes > 0)) {
    details.push(`${durationMinutes}m`);
  }
  const detailsLabel = details.length > 0 ? ` (${details.join(', ')})` : '';
  const headline =
    volumeStatus === 'pending'
      ? `${kind === 'feeding' ? 'Feed' : 'Pump'} start (needs volume)${detailsLabel}`
      : volumeStatus === 'unknown'
        ? `${kind === 'feeding' ? 'Feed' : 'Pump'} (volume forgotten)${detailsLabel}`
        : kind === 'feeding' && volume === 0 && breastMinutes != null && breastMinutes > 0
          ? `${breastMinutes}m breastfeed`
          : `${formatVolume(volume)} ${unitLabel(unit)} ${label}${detailsLabel}`;

  return (
    <div className="min-w-0" data-testid={`${kind}-session-card`}>
      <div className="flex items-center gap-2">
        <Icon
          className={cn(
            'size-4 shrink-0',
            kind === 'feeding' ? 'text-accent-terracotta' : 'text-sky-600',
          )}
          aria-hidden="true"
        />
        <span
          className={cn(
            'min-w-0 flex-1 truncate',
            size === 'card' && 'font-medium text-base',
            deleted && 'line-through text-muted-foreground',
          )}
        >
          {headline} · {timeLabel} ({dateLabel})
        </span>
      </div>
      {notes && !deleted && (
        <p className="mt-0.5 text-xs text-muted-foreground truncate">{notes}</p>
      )}
      {deleted && <p className="mt-0.5 text-xs text-muted-foreground">Removed</p>}
      {size === 'card' && !deleted && (
        <div className="mt-2">
          <Button size="sm" variant="ghost" asChild>
            <Link to="/baby">Open Baby Log</Link>
          </Button>
        </div>
      )}
    </div>
  );
}

export function FeedingSessionCard({ id, snapshot, size, parent }: RecordCardProps) {
  const { record, deleted, error } = useCardRecord<FeedingSession>({
    appId: 'baby',
    singular: 'feeding-session',
    plural: FEEDING_SESSIONS,
    id,
    snapshot,
    parent,
  });

  if (!record) {
    if (error) {
      return (
        <QueryError
          compact
          error={error}
          title="Couldn’t load feeding session"
          data-testid="feeding-card-error"
        />
      );
    }
    return <RecordTitleLine snapshot={snapshot} struck={deleted} />;
  }

  const unit: VolumeUnit =
    record.unit === 'oz' && record.volume_oz != null ? 'oz' : 'ml';
  const volume = unit === 'oz' ? record.volume_oz! : record.volume_ml;
  const volumeStatus: VolumeStatus =
    record.volume_status === 'unknown'
      ? 'unknown'
      : record.volume_status === 'pending'
        ? 'pending'
        : 'recorded';
  const rawBreast =
    volumeStatus === 'recorded'
      ? unit === 'oz'
        ? (record.breast_volume_oz ?? 0)
        : (record.breast_volume_ml ?? 0)
      : 0;
  const breastVolume = Math.min(volume, Math.max(0, rawBreast));
  const bottleVolume = Math.max(0, Math.round((volume - breastVolume) * 100) / 100);

  return (
    <EntryCardBody
      kind="feeding"
      at={record.fed_at}
      volume={volume}
      unit={unit}
      volumeStatus={volumeStatus}
      durationMinutes={record.duration_minutes}
      breastMinutes={record.breast_minutes}
      bottleVolume={bottleVolume}
      breastVolume={breastVolume}
      notes={record.notes}
      deleted={deleted}
      size={size}
    />
  );
}

export function PumpingSessionCard({ id, snapshot, size, parent }: RecordCardProps) {
  const { record, deleted, error } = useCardRecord<PumpingSession>({
    appId: 'baby',
    singular: 'pumping-session',
    plural: PUMPING_SESSIONS,
    id,
    snapshot,
    parent,
  });

  if (!record) {
    if (error) {
      return (
        <QueryError
          compact
          error={error}
          title="Couldn’t load pumping session"
          data-testid="pumping-card-error"
        />
      );
    }
    return <RecordTitleLine snapshot={snapshot} struck={deleted} />;
  }

  const unit: VolumeUnit =
    record.unit === 'oz' && record.volume_oz != null ? 'oz' : 'ml';
  const volume = unit === 'oz' ? record.volume_oz! : record.volume_ml;
  const volumeStatus: VolumeStatus =
    record.volume_status === 'unknown'
      ? 'unknown'
      : record.volume_status === 'pending'
        ? 'pending'
        : 'recorded';

  return (
    <EntryCardBody
      kind="pumping"
      at={record.pumped_at}
      volume={volume}
      unit={unit}
      volumeStatus={volumeStatus}
      notes={record.notes}
      deleted={deleted}
      size={size}
    />
  );
}

export function TummyTimeSessionCard({ id, snapshot, size, parent }: RecordCardProps) {
  const { record, deleted, error } = useCardRecord<TummyTimeSession>({
    appId: 'baby',
    singular: 'tummy-time-session',
    plural: TUMMY_TIME_SESSIONS,
    id,
    snapshot,
    parent,
  });

  if (!record) {
    if (error) {
      return (
        <QueryError
          compact
          error={error}
          title="Couldn’t load tummy time session"
          data-testid="tummy-time-card-error"
        />
      );
    }
    return <RecordTitleLine snapshot={snapshot} struck={deleted} />;
  }

  const dateLabel = formatShortDate(localDateKey(record.started_at));
  const timeLabel = formatReadableTime(record.started_at);

  return (
    <div className="min-w-0" data-testid="tummy-time-session-card">
      <div className="flex items-center gap-2">
        <Timer className="size-4 shrink-0 text-emerald-600" aria-hidden="true" />
        <span
          className={cn(
            'min-w-0 flex-1 truncate',
            size === 'card' && 'font-medium text-base',
            deleted && 'line-through text-muted-foreground',
          )}
        >
          {formatDurationSeconds(record.duration_seconds)} tummy time · {timeLabel} ({dateLabel})
        </span>
      </div>
      {record.notes && !deleted && (
        <p className="mt-0.5 text-xs text-muted-foreground truncate">{record.notes}</p>
      )}
      {deleted && <p className="mt-0.5 text-xs text-muted-foreground">Removed</p>}
      {size === 'card' && !deleted && (
        <div className="mt-2">
          <Button size="sm" variant="ghost" asChild>
            <Link to="/baby">Open Baby Log</Link>
          </Button>
        </div>
      )}
    </div>
  );
}

export function BabyTimerCard({ id, snapshot, size, parent }: RecordCardProps) {
  const { record, deleted, error } = useCardRecord<BabyTimer>({
    appId: 'baby',
    singular: 'baby-timer',
    plural: BABY_TIMERS,
    id,
    snapshot,
    parent,
  });

  if (!record) {
    if (error) {
      return (
        <QueryError
          compact
          error={error}
          title="Couldn’t load timer"
          data-testid="baby-timer-card-error"
        />
      );
    }
    return <RecordTitleLine snapshot={snapshot} struck={deleted} />;
  }

  const isFeeding = record.kind === 'feeding';
  const Icon = isFeeding ? Milk : Timer;
  const timeLabel = formatReadableTime(record.started_at);
  const statusLabel = record.stopped_at ? 'stopped' : 'running';

  return (
    <div className="min-w-0" data-testid="baby-timer-card">
      <div className="flex items-center gap-2">
        <Icon
          className={cn(
            'size-4 shrink-0',
            isFeeding ? 'text-accent-terracotta' : 'text-emerald-600',
          )}
          aria-hidden="true"
        />
        <span
          className={cn(
            'min-w-0 flex-1 truncate',
            size === 'card' && 'font-medium text-base',
            deleted && 'line-through text-muted-foreground',
          )}
        >
          {isFeeding ? 'Feed timer' : 'Tummy time timer'} ({statusLabel}) · started {timeLabel}
        </span>
      </div>
      {deleted && <p className="mt-0.5 text-xs text-muted-foreground">Cleared</p>}
      {size === 'card' && !deleted && (
        <div className="mt-2">
          <Button size="sm" variant="ghost" asChild>
            <Link to="/baby">Open Baby Log</Link>
          </Button>
        </div>
      )}
    </div>
  );
}

export function VitaminDDoseCard({ id, snapshot, size, parent }: RecordCardProps) {
  const { record, deleted, error } = useCardRecord<VitaminDDose>({
    appId: 'baby',
    singular: 'vitamin-d-dose',
    plural: VITAMIN_D_DOSES,
    id,
    snapshot,
    parent,
  });

  if (!record) {
    if (error) {
      return (
        <QueryError
          compact
          error={error}
          title="Couldn’t load vitamin D dose"
          data-testid="vitamin-d-card-error"
        />
      );
    }
    return <RecordTitleLine snapshot={snapshot} struck={deleted} />;
  }

  const dateLabel = formatShortDate(record.date);
  const timeLabel = record.administered_at ? formatReadableTime(record.administered_at) : null;

  return (
    <div className="min-w-0" data-testid="vitamin-d-dose-card">
      <div className="flex items-center gap-2">
        <Sun className="size-4 shrink-0 text-amber-500" aria-hidden="true" />
        <span
          className={cn(
            'min-w-0 flex-1 truncate',
            size === 'card' && 'font-medium text-base',
            deleted && 'line-through text-muted-foreground',
          )}
        >
          Vitamin D drops given{timeLabel ? ` · ${timeLabel}` : ''} ({dateLabel})
        </span>
      </div>
      {record.notes && !deleted && (
        <p className="mt-0.5 text-xs text-muted-foreground truncate">{record.notes}</p>
      )}
      {deleted && <p className="mt-0.5 text-xs text-muted-foreground">Removed</p>}
      {size === 'card' && !deleted && (
        <div className="mt-2">
          <Button size="sm" variant="ghost" asChild>
            <Link to="/baby">Open Baby Log</Link>
          </Button>
        </div>
      )}
    </div>
  );
}
