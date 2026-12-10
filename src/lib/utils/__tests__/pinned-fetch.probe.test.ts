import { describe, it, expect } from 'vitest';
import { getPinnedFetch } from '../pinned-fetch';

describe('getPinnedFetch', () => {
  it('gives every concurrent first caller the same client', async () => {
    const all = await Promise.all([getPinnedFetch(), getPinnedFetch(), getPinnedFetch(), getPinnedFetch()]);
    expect(all[0]).toBeTypeOf('function');
    expect(new Set(all).size).toBe(1);
  });
});
