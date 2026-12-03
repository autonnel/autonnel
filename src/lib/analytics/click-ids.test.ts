import { describe, expect, it } from 'vitest';
import { hasClickId } from './click-ids';

describe('hasClickId', () => {
  it('needs a click id parameter with a value', () => {
    expect(hasClickId('https://s.test/lp?utm_source=fb&fbclid=abc')).toBe(true);
    expect(hasClickId('https://s.test/lp?gclid=1#x')).toBe(true);
    expect(hasClickId('https://s.test/lp?fbclid=&x=1')).toBe(false);
    expect(hasClickId('https://s.test/lp?xfbclid=abc')).toBe(false);
    expect(hasClickId(null)).toBe(false);
  });
});
