import { describe, expect, it } from 'vitest';
import { resolveDateMacros } from './dates';

describe('resolveDateMacros', () => {
  it('$today-1 in Etc/GMT-8 near midnight UTC', () => {
    const now = new Date('2026-12-01T23:30:00Z'); // 07:30 on Dec 2 at UTC+8
    expect(resolveDateMacros({ startDate: '$today-1', endDate: '$today' }, now, 'Etc/GMT-8')).toEqual({
      startDate: '2026-12-01',
      endDate: '2026-12-02',
    });
    expect(resolveDateMacros({ d: '$today' }, now, 'UTC')).toEqual({ d: '2026-12-01' });
  });

  it('crosses months and years and recurses', () => {
    const now = new Date('2027-01-01T12:00:00Z');
    expect(
      resolveDateMacros(
        { a: '$today-1', b: ['$today+30', 'x', 3], c: { d: '$today-365', e: null }, f: '$todayish', g: '$today-1000' },
        now,
        'UTC',
      ),
    ).toEqual({ a: '2026-12-31', b: ['2027-01-31', 'x', 3], c: { d: '2026-01-01', e: null }, f: '$todayish', g: '$today-1000' });
  });
});
