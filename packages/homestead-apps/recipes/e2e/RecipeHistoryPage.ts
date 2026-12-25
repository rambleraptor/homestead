/**
 * Recipe history on the recipe page: the edit box ("What did you change?"),
 * the history line, older versions, comparisons and restoring.
 *
 * Written against the shared `Driver`, so it serves both test tiers.
 */

import type { Driver, Locator } from '../../../homestead-test-harness/driver/Driver';

export type ChangeKind = 'added' | 'removed' | 'changed' | 'same';

export class RecipeHistoryPage {
  constructor(readonly driver: Driver) {}

  private expect(locator: Locator) {
    return this.driver.expect(locator);
  }

  // --- Edit box -----------------------------------------------------------

  async describeChange(text: string) {
    await this.driver.getByTestId('recipe-edit-box-input').fill(text);
    await this.driver.getByTestId('recipe-edit-box-submit').click();
    await this.expect(this.driver.getByTestId('recipe-edit-box-proposal')).toBeVisible();
  }

  async expectProposedChange(kind: ChangeKind, text: string | RegExp) {
    await this.expect(this.changeLine('recipe-edit-box-diff', kind, text)).toBeVisible();
  }

  async expectProposedNote(note: string) {
    await this.expect(this.driver.getByTestId('recipe-edit-box-note')).toHaveValue(note);
  }

  async setProposedNote(note: string) {
    await this.driver.getByTestId('recipe-edit-box-note').fill(note);
  }

  async saveProposal() {
    await this.driver.getByTestId('recipe-edit-box-save').click();
    await this.expect(this.driver.getByTestId('recipe-edit-box-proposal')).toBeHidden();
  }

  async discardProposal() {
    await this.driver.getByTestId('recipe-edit-box-discard').click();
    await this.expect(this.driver.getByTestId('recipe-edit-box-proposal')).toBeHidden();
  }

  async expectEditBoxHidden() {
    await this.expect(this.driver.getByTestId('recipe-edit-box')).toBeHidden();
  }

  // --- The history line ---------------------------------------------------

  async expectCurrentRevision(number: number) {
    await this.expect(this.driver.getByTestId('recipe-history-bar')).toContainText(
      `revision #${number}`,
    );
  }

  async expectNoHistoryBar() {
    await this.expect(this.driver.getByTestId('recipe-history-bar')).toBeHidden();
  }

  async openOriginal() {
    await this.driver.getByTestId('recipe-history-original').click();
  }

  async openChanges() {
    await this.driver.getByTestId('recipe-history-changes').click();
  }

  async openHistory() {
    await this.driver.getByTestId('recipe-history-open').click();
    await this.expect(this.driver.getByTestId('recipe-history')).toBeVisible();
  }

  // --- History list -------------------------------------------------------

  async expectHistoryEntry(number: number, text: string | RegExp) {
    await this.expect(this.driver.getByTestId(`recipe-history-${number}`)).toContainText(text);
  }

  async expectHistoryEntries(count: number) {
    await this.expect(
      this.driver.getByTestId('recipe-history').locator(':scope > li'),
    ).toHaveCount(count);
  }

  async viewRevision(number: number) {
    await this.driver.getByTestId(`recipe-history-view-${number}`).click();
  }

  async compareRevision(number: number) {
    await this.driver.getByTestId(`recipe-history-compare-${number}`).click();
  }

  // --- An older version ---------------------------------------------------

  async expectViewing(text: string | RegExp) {
    await this.expect(this.driver.getByTestId('recipe-history-viewing')).toContainText(text);
  }

  async restore() {
    await this.driver.getByTestId('recipe-history-restore').click();
    await this.expect(this.driver.getByTestId('recipe-history-viewing')).toBeHidden();
  }

  async backToOurWay() {
    await this.driver.getByTestId('recipe-history-back').click();
  }

  // --- Comparing ----------------------------------------------------------

  async expectComparing(text: string | RegExp) {
    await this.expect(this.driver.getByTestId('recipe-history-heading')).toContainText(text);
  }

  async expectComparedChange(kind: ChangeKind, text: string | RegExp) {
    await this.expect(this.changeLine('recipe-compare', kind, text)).toBeVisible();
  }

  private changeLine(container: string, kind: ChangeKind, text: string | RegExp): Locator {
    return this.driver
      .getByTestId(container)
      .locator(`li[data-change="${kind}"]`)
      .filter({ hasText: text })
      .first();
  }
}
