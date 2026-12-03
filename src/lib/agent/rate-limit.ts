import type { CacheAdapter } from '@/lib/adapters/cache/types';

export const AGENT_TURNS_PER_MINUTE = 20;

// Soft limit: the read-then-write is not atomic and any cache failure lets the turn through.
export async function takeAgentTurn(
  cache: Pick<CacheAdapter, 'get' | 'set'>,
  key: { tenantId: string; userId: string },
  now: Date,
): Promise<boolean> {
  const minute = Math.floor(now.getTime() / 60_000);
  const cacheKey = `agent:turns:${key.tenantId}:${key.userId}:${minute}`;
  try {
    const used = (await cache.get<number>(cacheKey)) ?? 0;
    if (used >= AGENT_TURNS_PER_MINUTE) return false;
    await cache.set(cacheKey, used + 1, 120);
    return true;
  } catch {
    return true;
  }
}
