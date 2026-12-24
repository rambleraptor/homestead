/**
 * Baby Page Object Model — Feed/Pump switcher, 3-control quick-entry bar,
 * day-by-day session chips, guidelines toggle, and edit modal.
 *
 * Written against the shared `Driver` so it serves both Playwright and the
 * in-process VM tier.
 */

import type { Driver, Locator } from '../../../homestead-test-harness/driver/Driver';
import type { BabyLogKind } from '../types';

export class BabyPage {
  constructor(readonly driver: Driver) {}

  private expect(locator: Locator) {
    return this.driver.expect(locator);
  }

  async goto() {
    await this.driver.goto('/baby');
    await this.expect(this.driver.getByTestId('baby-page')).toBeVisible();
  }

  async selectMode(mode: BabyLogKind) {
    await this.driver.getByTestId(`baby-tab-${mode}`).click();
  }

  async expectEmptyState() {
    await this.expect(this.driver.getByTestId('baby-empty')).toBeVisible();
  }

  async toggleUnit() {
    await this.driver.getByTestId('baby-quick-unit-toggle').click();
  }

  async expectUnitLabel(label: 'mL' | 'oz') {
    await this.expect(this.driver.getByTestId('baby-quick-unit-toggle')).toHaveText(label);
  }

  async quickLog(volumeMl: number | string, opts?: { nudgeMinutes?: 5 | 10 | 15 | 30 }) {
    if (opts?.nudgeMinutes) {
      await this.driver.getByTestId('baby-quick-time-toggle').click();
      await this.driver.getByTestId(`baby-quick-nudge-${opts.nudgeMinutes}`).click();
    }

    await this.driver.getByTestId('baby-quick-volume').fill(String(volumeMl));
    await this.driver.getByTestId('baby-quick-submit').click();
  }

  async expectQuickError(pattern: RegExp) {
    await this.expect(this.driver.getByTestId('baby-quick-error')).toContainText(pattern);
  }

  async expectTodayTotal(mode: BabyLogKind, text: string | RegExp) {
    await this.expect(this.driver.getByTestId(`baby-today-${mode}-total`)).toContainText(text);
  }

  async expectTodayCount(mode: BabyLogKind, text: string | RegExp) {
    await this.expect(this.driver.getByTestId(`baby-today-${mode}-count`)).toContainText(text);
  }

  async expectNoDayBand(dateKey: string) {
    await this.expect(this.driver.getByTestId(`baby-day-band-${dateKey}`)).not.toBeVisible();
  }

  async expectDayBand(dateKey: string, label: string) {
    await this.expect(this.driver.getByTestId(`baby-day-band-${dateKey}`)).toContainText(label);
  }

  async toggleGuidelines() {
    await this.driver.getByTestId('baby-guidelines-toggle').click();
  }

  async expectGuidelinesVisible() {
    await this.expect(this.driver.getByTestId('baby-guidelines-panel')).toBeVisible();
  }

  async openEditForSession(id: string) {
    await this.driver.getByTestId(`baby-cell-${id}`).click();
    await this.expect(this.driver.getByTestId('baby-edit-form')).toBeVisible();
  }

  async startFeedTimer() {
    await this.driver.getByTestId('baby-quick-timer-start').click();
    await this.expect(this.driver.getByTestId('baby-quick-timer-banner')).toBeVisible();
  }

  async stopFeedTimer() {
    await this.driver.getByTestId('baby-quick-timer-stop').click();
    await this.expect(this.driver.getByTestId('baby-quick-volume')).toBeVisible();
  }

  async expectNoFeedTimer() {
    await this.expect(this.driver.getByTestId('baby-quick-timer-start')).toBeVisible();
  }

  async saveEdit(updates: { volumeMl?: number | string; durationMinutes?: number | string; notes?: string }) {
    if (updates.volumeMl !== undefined) {
      await this.driver.getByTestId('baby-edit-volume').fill(String(updates.volumeMl));
    }
    if (updates.durationMinutes !== undefined) {
      await this.driver.getByTestId('baby-edit-duration').fill(String(updates.durationMinutes));
    }
    if (updates.notes !== undefined) {
      await this.driver.getByTestId('baby-edit-notes').fill(updates.notes);
    }
    await this.driver.getByTestId('baby-edit-save').click();
    await this.expect(this.driver.getByTestId('baby-edit-form')).not.toBeVisible();
  }

  async deleteFromEditModal() {
    await this.driver.getByTestId('baby-edit-delete').click();
    await this.expect(this.driver.getByTestId('baby-edit-form')).not.toBeVisible();
  }

  async expectSessionCell(id: string, volumeText: string | RegExp) {
    await this.expect(this.driver.getByTestId(`baby-cell-${id}`)).toContainText(volumeText);
  }

  async expectSessionNotInList(id: string) {
    await this.expect(this.driver.getByTestId(`baby-cell-${id}`)).not.toBeVisible();
  }
}
