import { describe, expect, it } from 'vitest';
import { TagValidationError, canonicalizeTags, countTags, funnelIdsWithAnyTag, narrowScopeByTags, normalizeTags, parseTagsParam } from './tags';

describe('normalizeTags', () => {
  it('trims, collapses whitespace and dedupes case-insensitively keeping the first spelling', () => {
    expect(normalizeTags(['  VIP ', 'vip', 'Hair  Care', ''])).toEqual(['VIP', 'Hair Care']);
  });

  it('rejects a tag over 32 characters', () => {
    expect(() => normalizeTags(['x'.repeat(33)])).toThrow(TagValidationError);
    expect(normalizeTags(['x'.repeat(32)])).toEqual(['x'.repeat(32)]);
  });

  it('rejects more than 20 tags', () => {
    expect(() => normalizeTags(Array.from({ length: 21 }, (_, i) => `t${i}`))).toThrow(TagValidationError);
    expect(normalizeTags(Array.from({ length: 20 }, (_, i) => `t${i}`))).toHaveLength(20);
  });
});

describe('normalizeTags input checks', () => {
  it('rejects commas, which the filter syntax reserves', () => {
    expect(() => normalizeTags(['a,b'])).toThrow(TagValidationError);
  });

  it('rejects anything but a list of strings', () => {
    expect(() => normalizeTags('vip' as unknown)).toThrow(TagValidationError);
    expect(() => normalizeTags(null as unknown)).toThrow(TagValidationError);
    expect(() => normalizeTags([1] as unknown)).toThrow(TagValidationError);
  });
});

describe('countTags', () => {
  it('counts funnels per tag case-insensitively, sorted', () => {
    expect(countTags([{ tags: ['vip', 'Hair'] }, { tags: ['VIP'] }, { tags: [] }])).toEqual([
      { tag: 'Hair', count: 1 },
      { tag: 'vip', count: 2 },
    ]);
  });
});

describe('parseTagsParam', () => {
  it('splits on commas and drops blanks and duplicates', () => {
    expect(parseTagsParam(' a, ,B,b ')).toEqual(['a', 'B']);
  });

  it('treats empty or missing as no filter', () => {
    expect(parseTagsParam('')).toEqual([]);
    expect(parseTagsParam(',,')).toEqual([]);
    expect(parseTagsParam(null)).toEqual([]);
    expect(parseTagsParam(undefined)).toEqual([]);
  });
});

describe('scope narrowing', () => {
  const funnels = [
    { id: 'f1', tags: ['vip'] },
    { id: 'f2', tags: ['Hair'] },
    { id: 'f3', tags: [] },
  ];

  it('matches any selected tag, ignoring case', () => {
    expect([...funnelIdsWithAnyTag(funnels, ['VIP', 'hair'])].sort()).toEqual(['f1', 'f2']);
  });

  it('leaves the scope alone without tags', () => {
    expect(narrowScopeByTags({ all: true }, funnels, [])).toEqual({ all: true });
  });

  it('narrows a full scope to the tagged funnels', () => {
    expect(narrowScopeByTags({ all: true }, funnels, ['vip'])).toEqual({ all: false, funnelIds: ['f1'] });
  });

  it('never widens a restricted scope', () => {
    expect(narrowScopeByTags({ all: false, funnelIds: ['f2'] }, funnels, ['vip'])).toEqual({ all: false, funnelIds: [] });
  });

  it('matches nothing for an unknown tag', () => {
    expect(narrowScopeByTags({ all: true }, funnels, ['nope'])).toEqual({ all: false, funnelIds: [] });
  });
});

describe('normalizeTags options', () => {
  it('names the subject in the limit error', () => {
    expect(() => normalizeTags(Array.from({ length: 21 }, (_, i) => `t${i}`), { subject: 'An order' })).toThrow(
      'An order can have at most 20 tags',
    );
  });
});

describe('canonicalizeTags', () => {
  it('uses the known spelling and keeps unknown tags', () => {
    expect(canonicalizeTags(['vip', 'New'], ['VIP'])).toEqual(['VIP', 'New']);
  });

  it('dedupes after mapping to the known spelling', () => {
    expect(canonicalizeTags(['vip', 'VIP'], ['Vip'])).toEqual(['Vip']);
  });
});
