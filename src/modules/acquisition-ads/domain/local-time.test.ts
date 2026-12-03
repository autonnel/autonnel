import { describe, it, expect } from 'vitest';
import { localHourToUtc, localDayStartUtc } from './local-time';

describe('local-time', () => {
  it('converts a plain local hour', () => {
    expect(localHourToUtc('2026-11-23', 5, 'Asia/Shanghai').toISOString()).toBe('2026-11-22T21:00:00.000Z');
  });
  it('uses the first occurrence on DST fall-back', () => {
    expect(localHourToUtc('2026-11-01', 1, 'America/New_York').toISOString()).toBe('2026-11-01T05:00:00.000Z');
  });
  it('maps the skipped spring-forward hour to the following instant', () => {
    expect(localHourToUtc('2026-03-08', 2, 'America/New_York').toISOString()).toBe('2026-03-08T07:00:00.000Z');
  });
  it('handles half-hour zones for day start', () => {
    expect(localDayStartUtc('2026-11-23', 'Asia/Kolkata').toISOString()).toBe('2026-11-22T18:30:00.000Z');
  });
});
