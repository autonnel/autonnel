import { describe, it, expect } from 'vitest';
import { pageSnapshot } from './page-snapshot';

const base = {
  name: 'Home',
  draftData: null,
  publishedData: null,
  draftHtml: null,
  htmlContent: null,
  draftSettings: null,
  settings: null,
  meta: null,
  planContent: null,
};

describe('pageSnapshot', () => {
  it('prefers draft over published', () => {
    const s = pageSnapshot({
      ...base,
      draftData: { a: 1 },
      publishedData: { a: 2 },
      draftSettings: { s: 1 },
      settings: { s: 2 },
      draftHtml: '<p>d</p>',
      htmlContent: '<p>p</p>',
    });
    expect(s.draftData).toEqual({ a: 1 });
    expect(s.settings).toEqual({ s: 1 });
    expect(s.html).toBe('<p>d</p>');
  });

  it('falls back to published when there is no draft', () => {
    const s = pageSnapshot({ ...base, publishedData: { a: 2 }, settings: { s: 2 }, htmlContent: '<p>p</p>' });
    expect(s.draftData).toEqual({ a: 2 });
    expect(s.settings).toEqual({ s: 2 });
    expect(s.html).toBe('<p>p</p>');
  });

  it('defaults meta to the page name and missing values to null', () => {
    const s = pageSnapshot(base);
    expect(s).toEqual({ draftData: null, html: null, settings: null, meta: { title: 'Home' }, planContent: null });
  });
});
