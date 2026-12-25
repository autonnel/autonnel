import { describe, expect, it } from 'vitest';
import { matchesTagTerms, narrowScopeByAttributes, parseTagTerms, tagOptionGroups, type Attributes, type TagKeyInfo, changedAttributes, tagChips } from './filter';

const key = (name: string, multi: boolean): TagKeyInfo => ({ id: name.toLowerCase(), name, multi, requiredOn: [], isDefault: name === 'name', appliesTo: ['funnel'] });
const KEYS = [key('name', true), key('Project', false), key('Owner', false)];
const matches = (attributes: Attributes, ...raw: string[]) => matchesTagTerms(attributes, parseTagTerms(raw, KEYS));

describe('parseTagTerms', () => {
  it('splits at the first colon only when the prefix is a known key', () => {
    expect(parseTagTerms(['project:HY', 'Other:HY', 'Project:a:b'], KEYS)).toEqual([
      { key: 'Project', value: 'HY' },
      { key: null, value: 'Other:HY' },
      { key: 'Project', value: 'a:b' },
    ]);
  });
  it('reads an empty value as not set', () => {
    expect(parseTagTerms(['Project:'], KEYS)).toEqual([{ key: 'Project', value: null }]);
  });
  it('drops blank terms', () => {
    expect(parseTagTerms([' ', ''], KEYS)).toEqual([]);
  });
});

describe('matchesTagTerms', () => {
  it('ignores case', () => {
    expect(matches({ Project: ['HY'] }, 'project:hy')).toBe(true);
  });
  it('is any-of within a key', () => {
    expect(matches({ Project: ['B'] }, 'Project:A', 'Project:B')).toBe(true);
  });
  it('is all-of across keys', () => {
    expect(matches({ Project: ['A'], Owner: ['Y'] }, 'Project:A', 'Owner:X')).toBe(false);
    expect(matches({ Project: ['A'], Owner: ['X'] }, 'Project:A', 'Owner:X')).toBe(true);
  });
  it('finds a bare value under whichever key holds it', () => {
    expect(matches({ name: ['HY'] }, 'HY')).toBe(true);
    expect(matches({ Project: ['HY'] }, 'HY')).toBe(true);
  });
  it('keeps several bare values any-of, combined with keyed terms', () => {
    expect(matches({ name: ['b'], Project: ['A'] }, 'a1', 'b', 'Project:A')).toBe(true);
    expect(matches({ name: ['b'], Project: ['Z'] }, 'a1', 'b', 'Project:A')).toBe(false);
  });
  it('matches not set, alone or next to a value of the same key', () => {
    expect(matches({}, 'Project:')).toBe(true);
    expect(matches({ Project: ['A'] }, 'Project:')).toBe(false);
    expect(matches({ Project: ['A'] }, 'Project:', 'Project:A')).toBe(true);
  });
});

describe('narrowScopeByAttributes', () => {
  const funnels: Array<{ id: string; attributes: Attributes }> = [{ id: 'f1', attributes: { Project: ['A'] } }, { id: 'f2', attributes: { Project: ['A'] } }, { id: 'f3', attributes: {} }];
  it('returns the scope unchanged without terms', () => {
    const scope = { all: true } as const;
    expect(narrowScopeByAttributes(scope, funnels, [])).toBe(scope);
  });
  it('narrows and never widens', () => {
    const terms = parseTagTerms(['Project:A'], KEYS);
    expect(narrowScopeByAttributes({ all: true }, funnels, terms)).toEqual({ all: false, funnelIds: ['f1', 'f2'] });
    expect(narrowScopeByAttributes({ all: false, funnelIds: ['f2', 'f3'] }, funnels, terms)).toEqual({ all: false, funnelIds: ['f2'] });
  });
});

describe('tagOptionGroups', () => {
  it('follows key order, counts objects and offers unset for single keys only', () => {
    const groups = tagOptionGroups(
      [{ attributes: { name: ['vsl'], Project: ['B'] } }, { attributes: { name: ['VSL', 'ads'] } }, { attributes: { Project: ['A'] } }],
      KEYS,
    );
    expect(groups).toEqual([
      { key: 'name', single: false, options: [{ value: 'ads', count: 1 }, { value: 'vsl', count: 2 }] },
      { key: 'Project', single: true, options: [{ value: 'A', count: 1 }, { value: 'B', count: 1 }], unset: 1 },
      { key: 'Owner', single: true, options: [], unset: 3 },
    ]);
  });
});

describe('changedAttributes', () => {
  it('sends only the keys that differ, with [] for a cleared key', () => {
    expect(changedAttributes({ name: ['a'], Project: ['X'], Owner: ['o'] }, { name: ['a'], Project: ['Y'] })).toEqual({ Project: ['Y'], Owner: [] });
    expect(changedAttributes({ name: ['a'] }, { name: ['a'] })).toEqual({});
  });
});

describe('tagChips', () => {
  it('names the key except for the default one', () => {
    expect(tagChips({ name: ['vip', 'b'], Project: ['X'] }, 'name')).toEqual(['vip', 'b', 'Project: X']);
  });
});
