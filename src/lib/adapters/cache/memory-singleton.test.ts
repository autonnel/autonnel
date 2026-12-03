import { describe, it, expect } from 'vitest';
import { getMemoryCache } from './memory';

describe('getMemoryCache', () => {
  it('shares one instance through globalThis so a second bundled copy of the core sees the same cache', () => {
    const cache = getMemoryCache();
    expect((globalThis as Record<symbol, unknown>)[Symbol.for('autonnel.cache.memory')]).toBe(cache);
  });
});
