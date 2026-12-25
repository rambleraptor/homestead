import type { ResourceDefinition } from '@rambleraptor/homestead-core/resources/types';

/**
 * Collection plural identifiers — the URL segments aepbase uses for baby log
 * resources. Keeping `pumping-sessions` unchanged preserves existing records.
 */
export const PUMPING_SESSIONS = 'pumping-sessions' as const;
export const FEEDING_SESSIONS = 'feeding-sessions' as const;
export const TUMMY_TIME_SESSIONS = 'tummy-time-sessions' as const;
export const VITAMIN_D_DOSES = 'vitamin-d-doses' as const;
export const BABY_TIMERS = 'baby-timers' as const;

export const babyResources: ResourceDefinition[] = [
  {
    singular: 'pumping-session',
    plural: PUMPING_SESSIONS,
    description:
      'One expressed-milk pumping session recorded by the household: when it ' +
      'happened and the total volume obtained in milliliters (mL). Shared across ' +
      'the household so any member can log sessions and check daily progress.',
    user_settable_create: true,
    fields: {
      pumped_at: {
        type: 'string',
        format: 'date-time',
        required: true,
        description:
          'When the pumping session happened, as a UTC RFC 3339 instant ' +
          '(e.g. "2026-12-09T03:10:00Z" for 7:10 PM PST / UTC-8). Always convert ' +
          'from the user’s local timezone to UTC — never append "Z" to a local ' +
          'wall-clock time.',
      },
      volume_ml: {
        type: 'number',
        minimum: 0,
        required: true,
        description:
          'Total expressed milk volume in milliliters (mL). When `unit` is "oz", store the ' +
          'milliliter equivalent here (volume_oz * 29.5735, rounded to 1 decimal) and the ' +
          'exact ounces in `volume_oz`.',
      },
      unit: {
        type: 'string',
        enum: ['ml', 'oz'],
        description:
          'Unit the volume was entered in ("ml" or "oz"). Defaults to "ml" when omitted.',
      },
      volume_oz: {
        type: 'number',
        minimum: 0,
        description: 'Exact expressed milk volume in fluid ounces when `unit` is "oz".',
      },
      volume_status: {
        type: 'string',
        enum: ['recorded', 'pending', 'unknown'],
        description:
          'Whether volume is recorded ("recorded"), pending later entry ("pending", e.g. ' +
          'when 00 was entered just to stamp the start time), or forgotten ("unknown").',
      },
      notes: {
        type: 'string',
        description: 'Optional brief note about the session.',
      },
      created_by: { type: 'string', reference: { resource: 'user' } },
    },
  },
  {
    singular: 'feeding-session',
    plural: FEEDING_SESSIONS,
    description:
      'One baby feeding session recorded by the household: when it happened ' +
      'and the volume fed in milliliters (mL). Shared across the household so ' +
      'any caregiver can log feeds and check daily intake.',
    user_settable_create: true,
    fields: {
      fed_at: {
        type: 'string',
        format: 'date-time',
        required: true,
        description:
          'When the feeding session STARTED, as a UTC RFC 3339 instant ' +
          '(e.g. "2026-12-09T03:10:00Z" for 7:10 PM PST / UTC-8). Always convert ' +
          'from the user’s local timezone to UTC — never append "Z" to a local ' +
          'wall-clock time.',
      },
      volume_ml: {
        type: 'number',
        minimum: 0,
        required: true,
        description:
          'Volume fed to baby in milliliters (mL). When `unit` is "oz", store the ' +
          'milliliter equivalent here (volume_oz * 29.5735, rounded to 1 decimal) and the ' +
          'exact ounces in `volume_oz`.',
      },
      unit: {
        type: 'string',
        enum: ['ml', 'oz'],
        description:
          'Unit the volume was entered in ("ml" or "oz"). Defaults to "ml" when omitted.',
      },
      volume_oz: {
        type: 'number',
        minimum: 0,
        description: 'Exact volume fed in fluid ounces when `unit` is "oz".',
      },
      volume_status: {
        type: 'string',
        enum: ['recorded', 'pending', 'unknown'],
        description:
          'Whether volume is recorded ("recorded"), pending later entry ("pending", e.g. ' +
          'when 00 was entered just to stamp the start time), or forgotten ("unknown").',
      },
      duration_minutes: {
        type: 'number',
        minimum: 0,
        description: 'Optional duration of the feeding session in minutes.',
      },
      breast_minutes: {
        type: 'number',
        minimum: 0,
        description: 'Optional minutes spent nursing on the breast during this feeding session.',
      },
      breast_volume_ml: {
        type: 'number',
        minimum: 0,
        description:
          'Optional portion of `volume_ml` that came from the breast in milliliters (mL), ' +
          'e.g. from a weighted feed. Bottle volume is `volume_ml - breast_volume_ml`, so ' +
          'omitting this field means 100% bottle (the default).',
      },
      breast_volume_oz: {
        type: 'number',
        minimum: 0,
        description:
          'Optional exact portion of the feed volume from the breast in fluid ounces when `unit` is "oz".',
      },
      notes: {
        type: 'string',
        description: 'Optional brief note about the feeding (e.g. bottle, spit up).',
      },
      created_by: { type: 'string', reference: { resource: 'user' } },
    },
  },
  {
    singular: 'tummy-time-session',
    plural: TUMMY_TIME_SESSIONS,
    description:
      'One baby tummy time session recorded by the household: when it started ' +
      'and how long it lasted in seconds. Shared across the household.',
    user_settable_create: true,
    fields: {
      started_at: {
        type: 'string',
        format: 'date-time',
        required: true,
        description:
          'When the tummy time session started, as a UTC RFC 3339 instant ' +
          '(e.g. "2026-12-12T19:15:00Z" for 11:15 AM PST / UTC-8). Always convert ' +
          'from the user’s local timezone to UTC — never append "Z" to a local ' +
          'wall-clock time.',
      },
      duration_seconds: {
        type: 'integer',
        minimum: 1,
        required: true,
        description: 'Total length of the tummy time session in seconds (e.g. 155 for 2m 35s).',
      },
      notes: {
        type: 'string',
        description: 'Optional brief note about the tummy time session.',
      },
      created_by: { type: 'string', reference: { resource: 'user' } },
    },
  },
  {
    singular: 'vitamin-d-dose',
    plural: VITAMIN_D_DOSES,
    description:
      'Daily vitamin D drops administration record for the household. At most one ' +
      'dose may be administered per local calendar day (`date`). Shared across the ' +
      'household so caregivers can see whether today’s drops have already been given.',
    user_settable_create: true,
    fields: {
      date: {
        type: 'string',
        format: 'date',
        pattern: '^\\d{4}-\\d{2}-\\d{2}$',
        required: true,
        immutable: true,
        description:
          'Local calendar date the vitamin D drops were administered, as ISO YYYY-MM-DD ' +
          '(at most one record per day).',
      },
      administered_at: {
        type: 'string',
        format: 'date-time',
        description:
          'Optional UTC RFC 3339 instant when the vitamin D drops were administered ' +
          '(e.g. "2026-12-24T17:15:00Z" for 9:15 AM PST / UTC-8). Always convert from ' +
          'the user’s local timezone to UTC — never append "Z" to a local wall-clock time.',
      },
      notes: {
        type: 'string',
        description: 'Optional brief note about the dose (e.g. mixed into morning bottle).',
      },
      created_by: { type: 'string', reference: { resource: 'user' } },
    },
  },
  {
    singular: 'baby-timer',
    plural: BABY_TIMERS,
    description:
      'An active household stopwatch for a feeding or tummy time session, shared across ' +
      'all devices and household members. Deleted when the session is logged or discarded.',
    user_settable_create: true,
    fields: {
      kind: {
        type: 'string',
        enum: ['feeding', 'tummy-time'],
        required: true,
        description: 'Which stopwatch is active: "feeding" or "tummy-time".',
      },
      started_at: {
        type: 'string',
        format: 'date-time',
        required: true,
        description: 'UTC RFC 3339 instant when the active timer started.',
      },
      stopped_at: {
        type: 'string',
        format: 'date-time',
        description:
          'Optional UTC RFC 3339 instant when a feeding timer was stopped (awaiting volume entry). ' +
          'Null or omitted while the timer is still running.',
      },
      created_by: { type: 'string', reference: { resource: 'user' } },
    },
  },
];
