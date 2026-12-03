import { describe, expect, it } from 'vitest';
import { describeCron } from './cron-text';

describe('describeCron', () => {
  it('words the simple shapes', () => {
    expect(describeCron('0 9 * * *', 'UTC')).toBe('Daily at 09:00 UTC');
    expect(describeCron('*/15 * * * *', 'UTC')).toBe('Every 15 minutes');
    expect(describeCron('5 * * * *', 'UTC')).toBe('Hourly at :05');
    expect(describeCron('30 8 * * 1', 'Asia/Shanghai')).toBe('Every Mon at 08:30 Asia/Shanghai');
  });
  it('returns null for anything else', () => {
    expect(describeCron('0 9 1 * *', 'UTC')).toBeNull();
    expect(describeCron('0 9-17 * * 1-5', 'UTC')).toBeNull();
    expect(describeCron('bad', 'UTC')).toBeNull();
  });
});
