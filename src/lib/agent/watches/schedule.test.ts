import { describe, expect, it } from 'vitest';
import { checkSchedule, nextRun, parseCron } from './schedule';

describe('parseCron', () => {
  it('parses lists, ranges and steps', () => {
    const f = parseCron('*/15 9-17/4 1,15 * 1-5');
    expect([...f.minute].sort((a, b) => a - b)).toEqual([0, 15, 30, 45]);
    expect([...f.hour].sort((a, b) => a - b)).toEqual([9, 13, 17]);
    expect([...f.dayOfMonth].sort((a, b) => a - b)).toEqual([1, 15]);
    expect(f.dayOfMonthRestricted).toBe(true);
  });

  it('maps day-of-week 7 to Sunday', () => {
    expect([...parseCron('0 0 * * 7').dayOfWeek]).toEqual([0]);
  });

  it('rejects malformed expressions', () => {
    expect(() => parseCron('* * * *')).toThrow();
    expect(() => parseCron('60 * * * *')).toThrow();
    expect(() => parseCron('*/0 * * * *')).toThrow();
    expect(() => parseCron('5-1 * * * *')).toThrow();
    expect(() => parseCron('a * * * *')).toThrow();
  });
});

describe('nextRun', () => {
  it('*/15 next run across an hour', () => {
    const after = new Date('2026-12-02T10:50:30Z');
    expect(nextRun('*/15 * * * *', 'UTC', after)?.toISOString()).toBe('2026-12-02T11:00:00.000Z');
    expect(nextRun('*/15 * * * *', 'UTC', new Date('2026-12-02T11:00:00Z'))?.toISOString()).toBe(
      '2026-12-02T11:15:00.000Z',
    );
  });

  it('0 9 * * 1-5 skips the weekend in Asia/Shanghai', () => {
    const fri = new Date('2026-12-04T01:00:00Z'); // Friday 09:00 Shanghai
    expect(nextRun('0 9 * * 1-5', 'Asia/Shanghai', fri)?.toISOString()).toBe('2026-12-07T01:00:00.000Z');
  });

  it('either day field may match when both are restricted', () => {
    const after = new Date('2026-12-02T00:00:00Z'); // Wednesday
    expect(nextRun('0 0 1 * 5', 'UTC', after)?.toISOString()).toBe('2026-12-04T00:00:00.000Z');
  });

  it('handles DST in America/New_York', () => {
    const after = new Date('2026-03-08T06:00:00Z'); // 01:00 EST on the spring-forward day
    expect(nextRun('30 3 * * *', 'America/New_York', after)?.toISOString()).toBe('2026-03-08T07:30:00.000Z');
  });

  it('does not fire twice on the DST fall-back day', () => {
    const first = nextRun('30 1 * * *', 'America/New_York', new Date('2026-11-01T04:00:00Z'));
    expect(first?.toISOString()).toBe('2026-11-01T05:30:00.000Z');
    expect(nextRun('30 1 * * *', 'America/New_York', first!)?.toISOString()).toBe('2026-11-02T06:30:00.000Z');
  });

  it('crosses spring-forward with a day jump', () => {
    expect(nextRun('0 0 9 3 *', 'America/New_York', new Date('2026-03-07T12:00:00Z'))?.toISOString()).toBe(
      '2026-03-09T04:00:00.000Z',
    );
    expect(nextRun('0 3 8 3 *', 'America/New_York', new Date('2026-03-07T12:00:00Z'))?.toISOString()).toBe(
      '2026-03-08T07:00:00.000Z',
    );
  });

  it('10 monthly occurrences in America/New_York are fast', () => {
    nextRun('0 9 1 * *', 'America/New_York', new Date('2026-01-01T00:00:00Z'));
    const t0 = performance.now();
    let at = new Date('2026-12-02T00:00:00Z');
    for (let i = 0; i < 10; i++) at = nextRun('0 9 1 * *', 'America/New_York', at)!;
    expect(performance.now() - t0).toBeLessThan(500);
    expect(at.toISOString()).toBe('2027-10-01T13:00:00.000Z');
  });

  it('Feb 30 cron has no next run within 31 days', () => {
    expect(nextRun('0 0 30 2 *', 'UTC', new Date('2026-12-02T00:00:00Z'))).toBeNull();
  });

  it('is fast for */5 and monthly expressions', () => {
    const t0 = performance.now();
    let at = new Date('2026-12-02T00:00:00Z');
    for (let i = 0; i < 10; i++) at = nextRun('*/5 * * * *', 'Asia/Shanghai', at)!;
    expect(at.toISOString()).toBe('2026-12-02T00:50:00.000Z');
    at = new Date('2026-12-02T00:00:00Z');
    for (let i = 0; i < 10; i++) {
      const n = nextRun('0 9 1 * *', 'Europe/Berlin', at);
      expect(n).not.toBeNull();
      at = n!;
    }
    expect(at.toISOString()).toBe('2027-10-01T07:00:00.000Z');
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe('checkSchedule', () => {
  it('accepts a sane schedule', () => {
    expect(checkSchedule('*/5 * * * *', 'Asia/Shanghai')).toBeNull();
    expect(checkSchedule('0 9 * * 1-5', 'Europe/Berlin')).toBeNull();
  });

  it('takes a larger minimum interval', () => {
    const hour = 60 * 60 * 1000;
    const now = new Date('2026-12-02T00:00:00Z');
    expect(checkSchedule('*/30 * * * *', 'UTC', now, hour)).toMatch(/1 hour/);
    expect(checkSchedule('0 * * * *', 'UTC', now, hour)).toBeNull();
    expect(checkSchedule('0 */3 * * *', 'UTC', now, 6 * hour)).toMatch(/6 hours/);
    expect(checkSchedule('*/5 * * * *', 'UTC', now, 10 * 60 * 1000)).toMatch(/10 minutes/);
  });

  it('every minute is rejected by checkSchedule', () => {
    expect(checkSchedule('* * * * *', 'UTC')).toMatch(/5 minutes/);
    expect(checkSchedule('0,2 * * * *', 'UTC')).toMatch(/5 minutes/);
  });

  it('rejects unknown timezone, bad cron and no next run', () => {
    expect(checkSchedule('0 9 * * *', 'Mars/Base')).toMatch(/timezone/i);
    expect(checkSchedule('0 9 * *', 'UTC')).not.toBeNull();
    expect(checkSchedule('0 0 30 2 *', 'UTC')).toMatch(/31 days/);
  });
});
