import { describe, expect, it } from 'vitest';
import { AdapterRegistry } from '../../src/adapter/registry';
import { filterRecordsLocally, needsLocalFilter } from '../../src/adapter/filter';

const registry = new AdapterRegistry([
  {
    singular: 'note',
    plural: 'notes',
    fields: {
      title: { type: 'string' },
      tags: { type: 'array', items: { type: 'string' } },
      secret_body: { type: 'string', encrypted: true },
      meta: { type: 'object' },
    },
  },
]);
const noteReg = registry.getBySingular('note')!;

describe('adapter/filter — SQL pushdown vs local fallback', () => {
  it('pushes standard comparisons, has(), in, and string methods down to myhomestead SQL', () => {
    expect(needsLocalFilter('title == "Hello"', noteReg)).toBe(false);
    expect(needsLocalFilter('title.contains("Hello")', noteReg)).toBe(false);
    expect(needsLocalFilter('title.startsWith("He")', noteReg)).toBe(false);
    expect(needsLocalFilter('title.endsWith("lo")', noteReg)).toBe(false);
    expect(needsLocalFilter('"work" in tags', noteReg)).toBe(false);
    expect(needsLocalFilter('title in ["A", "B"]', noteReg)).toBe(false);
    expect(needsLocalFilter('has(title)', noteReg)).toBe(false);
  });

  it('keeps local fallback for quantifiers, regex matches, legacy function syntax, and encrypted/JSON fields', () => {
    expect(needsLocalFilter('tags.exists(t, t.contains("wo"))', noteReg)).toBe(true);
    expect(needsLocalFilter('tags.all(t, t != "")', noteReg)).toBe(true);
    expect(needsLocalFilter('title.matches("^He")', noteReg)).toBe(true);
    expect(needsLocalFilter('contains(title, "He")', noteReg)).toBe(true);
    expect(needsLocalFilter('secret_body == "x"', noteReg)).toBe(true);
    expect(needsLocalFilter('meta == "x"', noteReg)).toBe(true);
  });

  it('evaluates local quantifier filters accurately', () => {
    const rows = [
      { id: '1', tags: ['Work', 'Urgent'] },
      { id: '2', tags: ['Home'] },
    ];
    expect(filterRecordsLocally(rows, 'tags.exists(t, t.contains("urg"))').map((r) => r.id)).toEqual([
      '1',
    ]);
  });
});
