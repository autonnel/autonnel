import { describe, expect, it } from 'vitest';
import { TagValidationError, normalizeTags, parseTagsParam } from './tags';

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

describe('normalizeTags options', () => {
  it('names the subject in the limit error', () => {
    expect(() => normalizeTags(Array.from({ length: 21 }, (_, i) => `t${i}`), { subject: 'An order' })).toThrow(
      'An order can have at most 20 tags',
    );
  });
});

