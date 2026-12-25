/**
 * Baby Log (Feeding + Pumping) CRUD & quick-entry flows on the VM tier.
 */

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { bootHomestead, type Harness } from '@rambleraptor/homestead-test-harness/vm/boot';
import { BabyPage } from '../e2e/BabyPage';
import { localDateKey, previousDateKey, vitaminDRecordId } from '../utils/schedule';
import {
  createBabyTimer,
  createFeedingSession,
  createPumpingSession,
  createVitaminDDose,
  getFeedingSession,
  getPumpingSession,
  getTummyTimeSession,
  getVitaminDDose,
  listBabyTimers,
  listFeedingSessions,
  listPumpingSessions,
  listTummyTimeSessions,
  listVitaminDDoses,
} from '../e2e/helpers';

describe('Baby Log CRUD', () => {
  let h: Harness;
  let babyPage: BabyPage;
  let userToken: string;

  beforeEach(async () => {
    h = await bootHomestead();
    ({ token: userToken } = await h.loginAs(h.member));
    babyPage = new BabyPage(h.driver);
  });

  afterEach(async () => {
    await h.close();
  });

  test('shows the empty state when no feeds or pumps exist', async () => {
    await babyPage.goto();
    await babyPage.expectEmptyState();
    await babyPage.expectTodayTotal('feeding', '0 mL');
    await babyPage.expectTodayTotal('pumping', '0 mL');
  });

  test('validates empty volume submission inline', async () => {
    await babyPage.goto();
    await h.driver.getByTestId('baby-quick-submit').click();
    await babyPage.expectQuickError(/enter volume/i);
    expect(await listFeedingSessions(userToken)).toHaveLength(0);
  });

  test('quick-logs a feed and switches to pump in one tap', async () => {
    await babyPage.goto();
    await babyPage.quickLog(65);

    await babyPage.expectTodayTotal('feeding', '65 mL');
    await babyPage.expectTodayCount('feeding', '1 feed');

    await babyPage.selectMode('pumping');
    await babyPage.quickLog(78);

    await babyPage.expectTodayTotal('pumping', '78 mL');
    await babyPage.expectTodayCount('pumping', '1 pump');
    await babyPage.expectNoDayBand(localDateKey(new Date()));

    expect(await listFeedingSessions(userToken)).toHaveLength(1);
    expect(await listPumpingSessions(userToken)).toHaveLength(1);
  });

  test('quick-logs a feed with a time nudge', async () => {
    await babyPage.goto();
    const before = Date.now();
    await babyPage.quickLog(80, { nudgeMinutes: 10 });

    await babyPage.expectTodayTotal('feeding', '80 mL');

    const feeds = await listFeedingSessions(userToken);
    expect(feeds).toHaveLength(1);
    expect(feeds[0].volume_ml).toBe(80);
    const loggedMs = new Date(feeds[0].fed_at).getTime();
    expect(before - loggedMs).toBeGreaterThanOrEqual(8 * 60_000);
  });

  test('uses the feed stopwatch to capture start time, duration, and survive reload', async () => {
    await babyPage.goto();
    await babyPage.startFeedTimer();

    // Nudge start time 15 minutes earlier so duration is 15m, then reload to
    // confirm the active timer persists across page reloads.
    await h.driver.getByTestId('baby-quick-time-toggle').click();
    await h.driver.getByTestId('baby-quick-nudge-15').click();

    await h.driver.reload();
    await h.driver.expect(h.driver.getByTestId('baby-quick-timer-banner')).toBeVisible();

    await babyPage.stopFeedTimer();
    await babyPage.quickLog(72);

    await babyPage.expectNoFeedTimer();
    await babyPage.expectTodayTotal('feeding', '72 mL');

    const feeds = await listFeedingSessions(userToken);
    expect(feeds).toHaveLength(1);
    expect(feeds[0].volume_ml).toBe(72);
    expect(feeds[0].duration_minutes).toBe(15);
    await babyPage.expectSessionCell(feeds[0].id, '15m');
  });

  test('edits and deletes a feeding session via its chip', async () => {
    const feed = await createFeedingSession(userToken, {
      fed_at: new Date().toISOString(),
      volume_ml: 55,
    });

    await babyPage.goto();
    await babyPage.expectSessionCell(feed.id, '55');

    await babyPage.openEditForSession(feed.id);
    await babyPage.saveEdit({ volumeMl: 70, notes: 'Bottle' });

    await babyPage.expectTodayTotal('feeding', '70 mL');
    const updated = await getFeedingSession(userToken, feed.id);
    expect(updated.volume_ml).toBe(70);
    expect(updated.notes).toBe('Bottle');

    await babyPage.openEditForSession(feed.id);
    await babyPage.deleteFromEditModal();
    await babyPage.expectSessionNotInList(feed.id);
    expect(await listFeedingSessions(userToken)).toHaveLength(0);
  });

  test('shows Ideal badge once today pumping reaches 750+ mL and guideline bands on past days', async () => {
    const now = new Date();
    const atToday = (hour: number) =>
      new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 0, 0).toISOString();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 10, 0, 0);

    await createPumpingSession(userToken, { pumped_at: atToday(1), volume_ml: 400 });
    await createPumpingSession(userToken, { pumped_at: atToday(4), volume_ml: 360 });
    await createPumpingSession(userToken, {
      pumped_at: yesterday.toISOString(),
      volume_ml: 420,
    });

    await babyPage.goto();
    await babyPage.selectMode('pumping');
    await babyPage.expectTodayTotal('pumping', '760 mL');
    await babyPage.expectTodayCount('pumping', '2 pumps');
    await babyPage.expectDayBand(localDateKey(now), 'Ideal');
    await babyPage.expectDayBand(localDateKey(yesterday), 'Borderline');
  });

  test('edits and deletes a pumping session via its chip', async () => {
    const pump = await createPumpingSession(userToken, {
      pumped_at: new Date().toISOString(),
      volume_ml: 63,
    });

    await babyPage.goto();
    await babyPage.selectMode('pumping');
    await babyPage.expectSessionCell(pump.id, '63');

    await babyPage.openEditForSession(pump.id);
    await babyPage.saveEdit({ volumeMl: 90, notes: 'Power pump' });

    await babyPage.expectTodayTotal('pumping', '90 mL');
    const updated = await getPumpingSession(userToken, pump.id);
    expect(updated.volume_ml).toBe(90);
    expect(updated.notes).toBe('Power pump');

    await babyPage.openEditForSession(pump.id);
    await babyPage.deleteFromEditModal();
    await babyPage.expectSessionNotInList(pump.id);
    expect(await listPumpingSessions(userToken)).toHaveLength(0);
  });

  test('reveals guidelines on demand via the header info button', async () => {
    await babyPage.goto();
    await babyPage.toggleGuidelines();
    await babyPage.expectGuidelinesVisible();
  });

  test('switches between mL and oz per tab without auto-converting existing entries', async () => {
    const existingMl = await createFeedingSession(userToken, {
      fed_at: new Date().toISOString(),
      volume_ml: 60,
    });

    await babyPage.goto();
    await babyPage.expectTodayTotal('feeding', '60 mL');
    await babyPage.expectUnitLabel('mL');

    // Type a value, flip to oz — neither the typed value nor the existing 60 mL entry converts.
    await h.driver.getByTestId('baby-quick-volume').fill('2.5');
    await babyPage.toggleUnit();
    await babyPage.expectUnitLabel('oz');
    await h.driver.expect(h.driver.getByTestId('baby-quick-volume')).toHaveValue('2.5');
    await babyPage.expectTodayTotal('feeding', '60 mL');

    await h.driver.getByTestId('baby-quick-submit').click();

    await babyPage.expectTodayTotal('feeding', '≈134 mL');
    await babyPage.expectSessionCell(existingMl.id, '60');

    // Pump tab keeps its own independent unit preference (mL).
    await babyPage.selectMode('pumping');
    await babyPage.expectUnitLabel('mL');

    const feeds = await listFeedingSessions(userToken);
    const ozFeed = feeds.find((f) => f.unit === 'oz');
    expect(ozFeed?.volume_oz).toBe(2.5);
    await babyPage.selectMode('feeding');
    await babyPage.expectSessionCell(ozFeed!.id, '2.5oz');
  });

  test('tracks tummy time via stopwatch or manual minutes/seconds while staying collapsed by default', async () => {
    await babyPage.goto();

    // Collapsed by default so Feed/Pump remain primary.
    await h.driver.expect(h.driver.getByTestId('tummy-time-section')).toBeVisible();
    await h.driver.expect(h.driver.getByTestId('tummy-time-form')).not.toBeVisible();

    // 1-tap stopwatch start -> nudge -5m -> reload persistence -> Done auto-logs.
    await h.driver.getByTestId('tummy-time-timer-start').click();
    await h.driver.expect(h.driver.getByTestId('tummy-time-timer-banner')).toBeVisible();
    await h.driver.getByTestId('tummy-time-time-toggle').click();
    await h.driver.getByTestId('tummy-time-nudge-5').click();

    await h.driver.reload();
    await h.driver.expect(h.driver.getByTestId('tummy-time-timer-banner')).toBeVisible();
    await h.driver.getByTestId('tummy-time-timer-stop').click();
    await h.driver.expect(h.driver.getByTestId('tummy-time-timer-banner')).not.toBeVisible();

    let sessions = await listTummyTimeSessions(userToken);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].duration_seconds).toBeGreaterThanOrEqual(290);

    // Expand for manual min/sec entry, edit, and delete.
    await h.driver.getByTestId('tummy-time-toggle').click();
    await h.driver.expect(h.driver.getByTestId('tummy-time-form')).toBeVisible();
    await h.driver.getByTestId('tummy-time-minutes').fill('2');
    await h.driver.getByTestId('tummy-time-seconds').fill('35');
    await h.driver.getByTestId('tummy-time-submit').click();

    await h.driver.expect(h.driver.getByTestId('tummy-time-today-summary')).toContainText('2×');
    sessions = await listTummyTimeSessions(userToken);
    expect(sessions).toHaveLength(2);
    const manual = sessions.find((s) => s.duration_seconds === 155);
    expect(manual).toBeDefined();

    await h.driver.getByTestId(`tummy-time-cell-${manual!.id}`).click();
    await h.driver.expect(h.driver.getByTestId('tummy-time-edit-form')).toBeVisible();
    await h.driver.getByTestId('tummy-time-edit-minutes').fill('3');
    await h.driver.getByTestId('tummy-time-edit-seconds').fill('10');
    await h.driver.getByTestId('tummy-time-edit-notes').fill('Playmat');
    await h.driver.getByTestId('tummy-time-edit-save').click();
    await h.driver.expect(h.driver.getByTestId('tummy-time-edit-form')).not.toBeVisible();

    const updated = await getTummyTimeSession(userToken, manual!.id);
    expect(updated.duration_seconds).toBe(190);
    expect(updated.notes).toBe('Playmat');

    await h.driver.getByTestId(`tummy-time-cell-${manual!.id}`).click();
    await h.driver.getByTestId('tummy-time-edit-delete').click();
    await h.driver.expect(h.driver.getByTestId(`tummy-time-cell-${manual!.id}`)).not.toBeVisible();
    expect(await listTummyTimeSessions(userToken)).toHaveLength(1);
  });

  test('distinguishes 0 (recorded zero) from 00 (pending placeholder) and supports marking volume forgotten', async () => {
    await babyPage.goto();

    // Enter 0 on Feed -> recorded 0 mL (NOT pending, no reminder banner).
    await babyPage.quickLog('0');
    await babyPage.expectTodayCount('feeding', '1 feed');
    await h.driver.expect(h.driver.getByTestId('baby-pending-banner')).not.toBeVisible();
    let feeds = await listFeedingSessions(userToken);
    expect(feeds).toHaveLength(1);
    expect(feeds[0].volume_ml).toBe(0);
    expect(feeds[0].volume_status).toBe('recorded');
    await babyPage.expectSessionCell(feeds[0].id, '0');
    await babyPage.expectTodayTotal('feeding', '0 mL');

    // Enter 00 on Feed -> saved as pending, reminder banner appears, chip shows "?".
    await babyPage.quickLog('00');
    await h.driver.expect(h.driver.getByTestId('baby-pending-banner')).toContainText(
      '1 feed needs volume',
    );
    feeds = await listFeedingSessions(userToken);
    expect(feeds).toHaveLength(2);
    const pendingFeed = feeds.find((f) => f.volume_status === 'pending')!;
    expect(pendingFeed).toBeDefined();
    await babyPage.expectSessionCell(pendingFeed.id, '?');

    // Click the reminder banner -> volume input starts empty -> enter 75 -> resolves pending.
    await h.driver.getByTestId('baby-pending-banner').click();
    await h.driver.expect(h.driver.getByTestId('baby-edit-form')).toBeVisible();
    await h.driver.expect(h.driver.getByTestId('baby-edit-volume')).toHaveValue('');
    await babyPage.saveEdit({ volumeMl: 75 });

    await h.driver.expect(h.driver.getByTestId('baby-pending-banner')).not.toBeVisible();
    await babyPage.expectTodayTotal('feeding', '75 mL');
    expect((await getFeedingSession(userToken, pendingFeed.id)).volume_status).toBe('recorded');

    // Enter 00 on Pump -> mark volume forgotten -> clears reminder, keeps session count, shows "—".
    await babyPage.selectMode('pumping');
    await babyPage.quickLog('00');
    await h.driver.expect(h.driver.getByTestId('baby-pending-banner')).toContainText(
      '1 pump needs volume',
    );
    await h.driver.getByTestId('baby-pending-banner').click();
    await h.driver.getByTestId('baby-edit-mark-unknown').click();
    await h.driver.expect(h.driver.getByTestId('baby-edit-form')).not.toBeVisible();
    await h.driver.expect(h.driver.getByTestId('baby-pending-banner')).not.toBeVisible();

    const pumps = await listPumpingSessions(userToken);
    expect(pumps).toHaveLength(1);
    expect(pumps[0].volume_status).toBe('unknown');
    await babyPage.expectTodayCount('pumping', '1 pump');
    await babyPage.expectSessionCell(pumps[0].id, '—');
  });

  test('shows and copies the two-line milk bag label on pumping sessions only', async () => {
    const feed = await createFeedingSession(userToken, {
      fed_at: new Date(2026, 11, 16, 13, 0, 0).toISOString(),
      volume_ml: 90,
    });
    const pump = await createPumpingSession(userToken, {
      pumped_at: new Date(2026, 11, 16, 13, 0, 0).toISOString(),
      volume_ml: 150,
    });

    await babyPage.goto();

    // Feed modal should NOT show the milk bag label box.
    await babyPage.openEditForSession(feed.id);
    await h.driver.expect(h.driver.getByTestId('baby-edit-label-box')).not.toBeVisible();
    await h.driver.getByTestId('baby-edit-cancel').click();

    // Pump modal shows the two-line preview and copies it on click.
    await babyPage.selectMode('pumping');
    await babyPage.openEditForSession(pump.id);
    await h.driver.expect(h.driver.getByTestId('baby-edit-label-preview')).toHaveText(
      '12/16 1pm\n150mL',
    );

    let copiedText = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copiedText = text;
        },
      },
    });

    await h.driver.getByTestId('baby-edit-copy-label').click();
    await h.driver.expect(h.driver.getByTestId('baby-edit-copy-label')).toContainText('Copied');
    expect(copiedText).toBe('12/16 1pm\n150mL');
  });

  test('keeps quick entry bottle-only while supporting breast time and bottle/breast breakout in edit modal', async () => {
    await babyPage.goto();

    // Quick-log 60 mL (defaults to 100% bottle, no breast breakout shown).
    await babyPage.quickLog(60);
    await babyPage.expectTodayTotal('feeding', '60 mL');
    await h.driver.expect(h.driver.getByTestId('baby-today-feeding-breakout')).not.toBeVisible();

    const [feed] = await listFeedingSessions(userToken);
    expect(feed.volume_ml).toBe(60);
    expect(feed.breast_volume_ml ?? null).toBeNull();
    expect(feed.breast_minutes ?? null).toBeNull();

    // Open edit modal -> breastfeed details collapsed by default.
    await babyPage.openEditForSession(feed.id);
    await h.driver.expect(h.driver.getByTestId('baby-edit-breast-panel')).not.toBeVisible();

    // Expand breastfeed details, enter 15m on breast + 30 mL breast volume alongside 60 mL bottle.
    await h.driver.getByTestId('baby-edit-breast-toggle').click();
    await h.driver.expect(h.driver.getByTestId('baby-edit-breast-panel')).toBeVisible();
    await h.driver.getByTestId('baby-edit-breast-minutes').fill('15');
    await h.driver.getByTestId('baby-edit-breast-volume').fill('30');
    await h.driver
      .expect(h.driver.getByTestId('baby-edit-total-preview'))
      .toContainText('90 mL (60 bottle + 30 breast)');

    await h.driver.getByTestId('baby-edit-save').click();
    await h.driver.expect(h.driver.getByTestId('baby-edit-form')).not.toBeVisible();

    // Total and daily breakout update to 90 mL (60 bottle + 30 breast + 15m on breast).
    await babyPage.expectTodayTotal('feeding', '90 mL');
    await h.driver
      .expect(h.driver.getByTestId('baby-today-feeding-breakout'))
      .toHaveText('Bottle 60 mL · Breast 30 mL · 15m on breast');
    await babyPage.expectSessionCell(feed.id, '90');
    await babyPage.expectSessionCell(feed.id, '60+30');
    await babyPage.expectSessionCell(feed.id, '15m breast');

    const updated = await getFeedingSession(userToken, feed.id);
    expect(updated.volume_ml).toBe(90);
    expect(updated.breast_volume_ml).toBe(30);
    expect(updated.breast_minutes).toBe(15);

    // Reopening auto-expands breastfeed details with bottle (60) and breast (30) separated.
    await babyPage.openEditForSession(feed.id);
    await h.driver.expect(h.driver.getByTestId('baby-edit-breast-panel')).toBeVisible();
    await h.driver.expect(h.driver.getByTestId('baby-edit-volume')).toHaveValue('60');
    await h.driver.expect(h.driver.getByTestId('baby-edit-breast-volume')).toHaveValue('30');
    await h.driver.expect(h.driver.getByTestId('baby-edit-breast-minutes')).toHaveValue('15');
    await h.driver.getByTestId('baby-edit-cancel').click();
  });

  test('shares active feed and tummy time timers across household members', async () => {
    const tenMinAgo = new Date(Date.now() - 10 * 60_000).toISOString();
    const threeMinAgo = new Date(Date.now() - 3 * 60_000).toISOString();

    // Another household member starts both timers on their device.
    await createBabyTimer(h.householdMember.token, {
      kind: 'feeding',
      started_at: tenMinAgo,
    });
    await createBabyTimer(h.householdMember.token, {
      kind: 'tummy-time',
      started_at: threeMinAgo,
    });

    await babyPage.goto();

    // This member immediately sees both running timers.
    await h.driver.expect(h.driver.getByTestId('baby-quick-timer-banner')).toBeVisible();
    await h.driver.expect(h.driver.getByTestId('tummy-time-timer-banner')).toBeVisible();

    // Stop -> Resume -> reload confirms stopped_at clears cleanly on the server.
    await babyPage.stopFeedTimer();
    await h.driver.expect(h.driver.getByTestId('baby-quick-timer-summary')).toBeVisible();
    await h.driver.getByTestId('baby-quick-timer-resume').click();
    await h.driver.expect(h.driver.getByTestId('baby-quick-timer-banner')).toBeVisible();

    await h.driver.reload();
    await h.driver.expect(h.driver.getByTestId('baby-quick-timer-banner')).toBeVisible();

    // Stop and log feed -> clears the shared feeding timer.
    await babyPage.stopFeedTimer();
    await babyPage.quickLog(70);
    await babyPage.expectNoFeedTimer();
    await babyPage.expectTodayTotal('feeding', '70 mL');

    // Finish tummy time -> logs session and clears the shared tummy-time timer.
    await h.driver.getByTestId('tummy-time-timer-stop').click();
    await h.driver.expect(h.driver.getByTestId('tummy-time-timer-banner')).not.toBeVisible();

    const remainingTimers = await listBabyTimers(userToken);
    expect(remainingTimers).toHaveLength(0);
    expect(await listFeedingSessions(userToken)).toHaveLength(1);
    expect(await listTummyTimeSessions(userToken)).toHaveLength(1);
  });

  test('household members share both feeding and pumping logs', async () => {
    await createFeedingSession(h.householdMember.token, {
      fed_at: new Date().toISOString(),
      volume_ml: 60,
    });
    await createPumpingSession(h.householdMember.token, {
      pumped_at: new Date().toISOString(),
      volume_ml: 85,
    });

    await babyPage.goto();
    await babyPage.expectTodayTotal('feeding', '60 mL');
    await babyPage.expectTodayTotal('pumping', '85 mL');
  });

  test('tracks once-daily vitamin D drops while staying collapsed by default', async () => {
    const todayKey = localDateKey(new Date());
    const yesterdayKey = previousDateKey(todayKey);

    await babyPage.goto();

    // Collapsed by default alongside tummy time so Feed/Pump remain primary.
    await h.driver.expect(h.driver.getByTestId('vitamin-d-section')).toBeVisible();
    await h.driver.expect(h.driver.getByTestId('vitamin-d-form')).not.toBeVisible();
    await h.driver
      .expect(h.driver.getByTestId('vitamin-d-today-summary'))
      .toContainText('Not given today');
    await h.driver.expect(h.driver.getByTestId('vitamin-d-mark-today')).toBeVisible();

    // 1-tap Mark given -> creates today's dose and disables re-marking today.
    await h.driver.getByTestId('vitamin-d-mark-today').click();
    await h.driver.expect(h.driver.getByTestId('vitamin-d-today-done')).toBeVisible();
    await h.driver.expect(h.driver.getByTestId('vitamin-d-mark-today')).not.toBeVisible();
    await h.driver.expect(h.driver.getByTestId('vitamin-d-today-summary')).toContainText('Given');

    let doses = await listVitaminDDoses(userToken);
    expect(doses).toHaveLength(1);
    expect(doses[0].id).toBe(vitaminDRecordId(todayKey));
    expect(doses[0].date).toBe(todayKey);
    expect(doses[0].administered_at).toBeTruthy();

    // Expand: defaults to yesterday so backfilling is 1 tap; selecting today is blocked once-daily.
    await h.driver.getByTestId('vitamin-d-toggle').click();
    await h.driver.expect(h.driver.getByTestId('vitamin-d-form')).toBeVisible();
    await h.driver.expect(h.driver.getByTestId('vitamin-d-date-input')).toHaveValue(yesterdayKey);

    await h.driver.getByTestId('vitamin-d-date-input').fill(todayKey);
    await h.driver.expect(h.driver.getByTestId('vitamin-d-already-logged')).toBeVisible();
    await h.driver.expect(h.driver.getByTestId('vitamin-d-submit')).toBeDisabled();

    // Backfill yesterday -> succeeds; trying yesterday again is blocked.
    await h.driver.getByTestId('vitamin-d-date-input').fill(yesterdayKey);
    await h.driver.getByTestId('vitamin-d-submit').click();
    await h.driver.expect(h.driver.getByTestId(`vitamin-d-cell-${yesterdayKey}`)).toBeVisible();
    await h.driver.expect(h.driver.getByTestId('vitamin-d-submit')).toBeDisabled();

    doses = await listVitaminDDoses(userToken);
    expect(doses).toHaveLength(2);

    // Edit today's dose via its chip: update time and notes.
    await h.driver.getByTestId(`vitamin-d-cell-${todayKey}`).click();
    await h.driver.expect(h.driver.getByTestId('vitamin-d-edit-form')).toBeVisible();
    await h.driver.getByTestId('vitamin-d-edit-time').fill('09:15');
    await h.driver.getByTestId('vitamin-d-edit-notes').fill('Mixed in morning bottle');
    await h.driver.getByTestId('vitamin-d-edit-save').click();
    await h.driver.expect(h.driver.getByTestId('vitamin-d-edit-form')).not.toBeVisible();

    const updated = await getVitaminDDose(userToken, vitaminDRecordId(todayKey));
    expect(updated.notes).toBe('Mixed in morning bottle');
    await h.driver
      .expect(h.driver.getByTestId('vitamin-d-today-summary'))
      .toContainText('Given · 9:15A');

    // Remove today's dose -> re-enables Mark given, and re-marking revives the same day record cleanly.
    await h.driver.getByTestId(`vitamin-d-cell-${todayKey}`).click();
    await h.driver.getByTestId('vitamin-d-edit-delete').click();
    await h.driver.expect(h.driver.getByTestId('vitamin-d-edit-form')).not.toBeVisible();
    await h.driver.expect(h.driver.getByTestId('vitamin-d-mark-today')).toBeVisible();
    expect(await listVitaminDDoses(userToken)).toHaveLength(1);

    await h.driver.getByTestId('vitamin-d-mark-today').click();
    await h.driver.expect(h.driver.getByTestId('vitamin-d-today-done')).toBeVisible();
    expect(await listVitaminDDoses(userToken)).toHaveLength(2);
  });

  test('shares daily vitamin D status across household members to prevent double dosing', async () => {
    const todayKey = localDateKey(new Date());
    await createVitaminDDose(
      h.householdMember.token,
      {
        date: todayKey,
        administered_at: new Date().toISOString(),
      },
      vitaminDRecordId(todayKey),
    );

    await babyPage.goto();
    await h.driver.expect(h.driver.getByTestId('vitamin-d-today-done')).toBeVisible();
    await h.driver.expect(h.driver.getByTestId('vitamin-d-mark-today')).not.toBeVisible();
  });
});
