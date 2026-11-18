/**
 * Groceries — sorting the list by store section, on the VM tier.
 *
 * A new item is put in its section as it is added (the `groceries-shelve`
 * sync) and `groceries:categorize` sorts the whole list: both put one
 * multiple-choice question per item to the Gemini Decisions API and save each
 * answer as the item's `category`. The API
 * here is an in-process stand-in that answers from the item's name, so these
 * specs check the round trip — every item asked about, the answers saved, the
 * list redrawn in section order — not the model's judgement.
 */

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { bootHomestead, type Harness } from '@rambleraptor/homestead-test-harness/vm/boot';
import { registerService } from '@rambleraptor/homestead-test-harness/vm/fetch-shim';
import { e2eClient, postCustomMethod } from '../../../../tests/e2e/utils/aepbase-helpers';

const STUB_ORIGIN = 'http://decisions-stub.test';
const STUB_KEY = 'decisions-stub-key';

/** What the stand-in "knows": a word in the question → the section it picks. */
const SHELVES: Record<string, string> = {
  milk: 'dairy-eggs',
  apples: 'produce',
  bread: 'bakery',
  zucchini: 'produce',
};

interface StubRequest {
  model: string;
  questions: Record<string, { type: string; instructions: string; criteria: Record<string, string> }>;
}

/** Serve the Decisions API in-process; returns the requests it received. */
function installDecisionsStub(): StubRequest[] {
  const requests: StubRequest[] = [];
  registerService(STUB_ORIGIN, async (request) => {
    if (request.headers.get('x-goog-api-key') !== STUB_KEY) {
      return Response.json({ error: { code: 'unauthenticated', message: 'API key not valid.' } }, { status: 401 });
    }
    const body = (await request.json()) as StubRequest;
    requests.push(body);
    const answers = Object.fromEntries(
      Object.entries(body.questions).map(([key, q]) => {
        const word = Object.keys(SHELVES).find((w) => q.instructions.toLowerCase().includes(w));
        const choice = word ? SHELVES[word] : 'other';
        return [key, { type: 'choice', choice, confidence: 0.95, probabilities: { [choice]: 0.95 } }];
      }),
    );
    return Response.json({ answers });
  });
  return requests;
}

interface GroceryRecord {
  id: string;
  name: string;
  checked: boolean;
  category?: string;
}

describe('Groceries — sort by section', () => {
  let h: Harness;
  let token: string;
  let requests: StubRequest[];

  beforeEach(async () => {
    h = await bootHomestead();
    ({ token } = await h.loginAs(h.member));
    requests = installDecisionsStub();
    process.env.GEMINI_DECISIONS_BASE_URL = STUB_ORIGIN;
    process.env.GEMINI_API_KEY = STUB_KEY;
  });

  afterEach(async () => {
    delete process.env.GEMINI_DECISIONS_BASE_URL;
    delete process.env.GEMINI_API_KEY;
    await h.close();
  });

  /**
   * Items already on the list, each filed under Other — so adding them asks
   * nothing (they have a section) and a sort has something to change.
   */
  const seed = async (...names: string[]) => {
    const groceries = e2eClient(token).collection<GroceryRecord>('groceries');
    for (const name of names) await groceries.create({ name, category: 'other' });
    return groceries;
  };

  test('decides a section for every item in one request and saves it', async () => {
    const groceries = await seed('2 gallons milk', 'Apples', 'Birthday candles');

    const res = await postCustomMethod(token, '/groceries:categorize', {});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ sorted: 3, changed: 2 });

    expect(requests).toHaveLength(1);
    expect(requests[0].model).toBe('gemini-decision-1');
    expect(Object.keys(requests[0].questions)).toHaveLength(3);

    const saved = new Map((await groceries.listAll()).map((item) => [item.name, item.category]));
    expect(saved.get('2 gallons milk')).toBe('dairy-eggs');
    expect(saved.get('Apples')).toBe('produce');
    expect(saved.get('Birthday candles')).toBe('other');

    // A second pass has nothing to change.
    const again = await postCustomMethod(token, '/groceries:categorize', {});
    expect(await again.json()).toMatchObject({ sorted: 3, changed: 0 });
  });

  test('says what is missing when there is no Gemini key', async () => {
    await seed('Milk');
    delete process.env.GEMINI_API_KEY;

    const res = await postCustomMethod(token, '/groceries:categorize', {});
    expect(res.status).toBe(503);
    expect(((await res.json()) as { detail: string }).detail).toMatch(/Gemini API key/);
  });

  test("passes on the API's refusal instead of failing silently", async () => {
    await seed('Milk');
    process.env.GEMINI_API_KEY = 'wrong-key';

    const res = await postCustomMethod(token, '/groceries:categorize', {});
    expect(res.status).toBe(424);
    expect(((await res.json()) as { detail: string }).detail).toMatch(/API key not valid/);
  });

  test('the menu sorts the list into sections, in walking order', async () => {
    await seed('Milk', 'Apples', 'Bread');
    const d = h.driver;
    await d.goto('/groceries');
    await d.expect(d.getByText('Milk')).toBeVisible();
    await d.expect(d.getByTestId('grocery-section-heading')).toHaveCount(1);

    await d.getByTestId('groceries-menu-button').click();
    await d.getByTestId('sort-groceries-button').click();

    const headings = d.getByTestId('grocery-section-heading');
    await d.expect(headings).toHaveCount(3);
    await d.expect(headings.nth(0)).toHaveText('Produce');
    await d.expect(headings.nth(1)).toHaveText('Bakery');
    await d.expect(headings.nth(2)).toHaveText('Dairy & Eggs');

    const rows = d.getByTestId('grocery-item');
    await d.expect(rows.nth(0)).toContainText('Apples');
    await d.expect(rows.nth(1)).toContainText('Bread');
    await d.expect(rows.nth(2)).toContainText('Milk');

  });

  test('an item is put in its section as it is added, however it is added', async () => {
    const groceries = e2eClient(token).collection<GroceryRecord>('groceries');
    const milk = await groceries.create({ name: 'Milk' });

    // One question, about the one item; the answer is saved after the write returns.
    await expect.poll(async () => (await groceries.record(milk.id).get()).category).toBe('dairy-eggs');
    expect(requests).toHaveLength(1);
    expect(Object.keys(requests[0].questions)).toHaveLength(1);

    // Saving the section is not an addition: it asks nothing more.
    await groceries.record(milk.id).update({ notes: '2%' });
    expect(requests).toHaveLength(1);
  });

  test('an item added from the list moves under its section heading', async () => {
    await seed('Birthday candles');
    const d = h.driver;
    await d.goto('/groceries');
    await d.expect(d.getByText('Birthday candles')).toBeVisible();

    await d.getByTestId('quick-add-input').fill('Zucchini');
    await d.getByRole('button', { name: 'Add item' }).click();

    // No reload and nothing more to fill in: the section arrives on the change feed.
    const headings = d.getByTestId('grocery-section-heading');
    await d.expect(headings).toHaveCount(2);
    await d.expect(headings.nth(0)).toHaveText('Produce');
    await d.expect(headings.nth(1)).toHaveText('Other');
    const rows = d.getByTestId('grocery-item');
    await d.expect(rows.nth(0)).toContainText('Zucchini');
    await d.expect(rows.nth(1)).toContainText('Birthday candles');
  });

  test('without a Gemini key an added item just stays unsorted', async () => {
    delete process.env.GEMINI_API_KEY;
    const d = h.driver;
    await d.goto('/groceries');
    await d.getByTestId('quick-add-input').fill('Zucchini');
    await d.getByRole('button', { name: 'Add item' }).click();
    await d.expect(d.getByTestId('grocery-item')).toHaveCount(1);

    // Sorting says what's missing; nothing was asked along the way.
    const res = await postCustomMethod(token, '/groceries:categorize', {});
    expect(res.status).toBe(503);
    expect(requests).toHaveLength(0);
    await d.expect(d.getByTestId('grocery-section-heading')).toHaveCount(0);
  });
});
