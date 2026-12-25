/**
 * Baby App Configuration
 *
 * Household feeding and pumping tracker with one-tap entry, daily totals,
 * and lactation volume guidelines (8–12 pumps/24h, 750+ mL ideal).
 */

import type { AppConfig } from '@rambleraptor/homestead-core/apps/types';
import { babyResources } from './resources';

export const babyApp: AppConfig = {
  id: 'baby',
  name: 'Baby',
  description: 'Quick-entry feeding and pumping log with daily totals',
  resources: babyResources,
  chat: {
    instructions: [
      'The Baby app tracks four logs: `feeding-session` (what baby drank — `fed_at` is the feed ' +
        'START time, with optional `duration_minutes`), `pumping-session` (expressed milk pumped, ' +
        'timestamp in `pumped_at`), `tummy-time-session` (`started_at` and `duration_seconds`), ' +
        'and `vitamin-d-dose` (daily vitamin D drops — `date` as local ISO `YYYY-MM-DD`, with ' +
        'optional `administered_at` UTC instant and `notes`). Active shared household stopwatches ' +
        'are stored separately in `baby-timer` and deleted once logged.',
      'Vitamin D drops can only be administered ONCE per local calendar day (`date`). Always ' +
        'check existing `vitamin-d-dose` records for that `date` before creating one — never ' +
        'create a second dose on the same day.',
      'Always convert the user’s local date and time from their timezone (given in `Now:`) to a ' +
        'UTC RFC 3339 instant before writing `fed_at`, `pumped_at`, or `started_at` — never ' +
        'append `Z` directly to a local wall-clock time (for example, in America/Los_Angeles ' +
        '(PST, UTC-8), 12:00 AM on Dec 8 is `2026-12-08T08:00:00Z` and 7:10 PM on Dec 8 is ' +
        '`2026-12-09T03:10:00Z`). If no time is specified, use the current instant in UTC.',
      'If someone reports volume in ounces (oz), keep their exact ounces by setting `unit: "oz"`, ' +
        '`volume_oz` to the exact number of ounces, and `volume_ml` to `Math.round(oz * 29.5735 * 10) / 10`. ' +
        'If they report milliliters (mL), set `unit: "ml"` and `volume_ml` directly.',
      'If someone logs a feed or pump start time without a volume yet (e.g. "00"), store ' +
        '`volume_ml: 0` and `volume_status: "pending"`. If they log an actual zero volume ' +
        '(0 mL / 0 oz), store `volume_ml: 0` and `volume_status: "recorded"`. If they say ' +
        'they forgot the volume, store `volume_ml: 0` and `volume_status: "unknown"`.',
      'Feeding volumes default to bottle. If someone also reports time on the breast or a ' +
        'breast vs. bottle volume split (e.g. weighted feed), store `breast_minutes`, keep ' +
        '`volume_ml` (and `volume_oz` when in oz) as the TOTAL volume (bottle + breast), and ' +
        'set `breast_volume_ml` (and `breast_volume_oz` when in oz) to the breast portion.',
      'Daily pumping goals are 8–12 sessions per 24-hour calendar day (midnight to midnight local ' +
        'time), with 750+ mL ideal, 350–500 mL borderline, and under 350 mL low.',
    ],
  },
  records: {
    'feeding-session': {
      component: () =>
        import('./components/cards/BabyRecordCards').then((m) => m.FeedingSessionCard),
    },
    'pumping-session': {
      component: () =>
        import('./components/cards/BabyRecordCards').then((m) => m.PumpingSessionCard),
    },
    'tummy-time-session': {
      component: () =>
        import('./components/cards/BabyRecordCards').then((m) => m.TummyTimeSessionCard),
    },
    'vitamin-d-dose': {
      component: () =>
        import('./components/cards/BabyRecordCards').then((m) => m.VitaminDDoseCard),
    },
    'baby-timer': {
      component: () => import('./components/cards/BabyRecordCards').then((m) => m.BabyTimerCard),
    },
  },
  web: {
    icon: () => import('lucide-react').then((m) => m.Baby),
    basePath: '/baby',
    homeScreenIcon: '/app-icons/baby.png',
    routes: [
      {
        path: '',
        index: true,
        component: () => import('./components/BabyHome').then((m) => m.BabyHome),
      },
    ],
    showInNav: true,
    navOrder: 9,
    section: 'Health',
    widgets: [
      {
        id: 'baby-quick-log',
        label: 'Baby Log',
        summary: () => import('./hooks/useBabySummary'),
        component: () => import('./components/BabyWidget').then((m) => m.BabyWidget),
        order: 4,
      },
    ],
  },
};
