import { describe, it, expect } from 'vitest';
import { isCrawlerAsn, notCrawlerAsnSql } from './crawler-asn';

describe('crawler ASNs', () => {
  it('flags Meta and cloud networks only', () => {
    expect(isCrawlerAsn(32934)).toBe(true);
    expect(isCrawlerAsn(16509)).toBe(true);
    expect(isCrawlerAsn(2914)).toBe(true);
    expect(isCrawlerAsn(2856)).toBe(false);
    expect(isCrawlerAsn(13335)).toBe(false);
    expect(isCrawlerAsn(null)).toBe(false);
    expect(isCrawlerAsn(undefined)).toBe(false);
  });

  it('builds a SQL guard that lets rows without an ASN through', () => {
    const sql = notCrawlerAsnSql('ce."asn"');
    expect(sql.startsWith('(ce."asn" IS NULL OR ce."asn" <> ALL(ARRAY[32934,')).toBe(true);
    expect(sql).toMatch(/^[\w"(). <>=,[\]]+$/);
  });
});
