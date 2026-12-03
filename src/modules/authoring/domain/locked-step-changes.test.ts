import { describe, it, expect } from 'vitest';
import { touchedStepPageIds } from './locked-step-changes';

const s = (stepSlug: string, pageId: string) => ({ stepSlug, pageId });

describe('touchedStepPageIds', () => {
  const before = [s('a', 'P1'), s('b', 'P2')];

  it('reports a replaced page', () => {
    expect(touchedStepPageIds(before, [s('a', 'P1'), s('b', 'P3')])).toEqual(['P2']);
  });

  it('reports a removed step', () => {
    expect(touchedStepPageIds(before, [s('a', 'P1')])).toEqual(['P2']);
  });

  it('reports a renamed step slug', () => {
    expect(touchedStepPageIds(before, [s('a2', 'P1'), s('b', 'P2')])).toEqual(['P1']);
  });

  it('ignores a reorder', () => {
    expect(touchedStepPageIds(before, [s('b', 'P2'), s('a', 'P1')])).toEqual([]);
  });

  it('ignores an appended step', () => {
    expect(touchedStepPageIds(before, [...before, s('c', 'P9')])).toEqual([]);
  });
});
