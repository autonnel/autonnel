import { expect, it } from 'vitest';
import { entryPageIdOf } from './funnel-step-order';

const steps = [{ pageId: 'ty' }, { pageId: 'co' }, { pageId: 'lp' }, { pageId: 'gone' }];

it('is the first landing or checkout page in workflow order', () => {
  expect(entryPageIdOf(steps, new Map([['ty', 'THANKYOU'], ['co', 'CHECKOUT'], ['lp', 'CUSTOM']]))).toBe('lp');
  expect(entryPageIdOf(steps, new Map([['ty', 'THANKYOU'], ['co', 'CHECKOUT'], ['lp', 'UPSELL']]))).toBe('co');
});

it('is null for a funnel with neither', () => {
  expect(entryPageIdOf(steps, new Map([['ty', 'THANKYOU']]))).toBeNull();
  expect(entryPageIdOf([], new Map())).toBeNull();
});
