import { beforeEach, describe, expect, it, vi } from 'vitest';

const denial = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api/feature-denial', () => ({ featureDenial: denial }));
vi.mock('@/composition/watches-api-deps', () => ({
  makeWatchesApiDeps: () => {
    throw new Error('must not be reached');
  },
}));
vi.mock('@/modules/identity/published/principal', () => ({ getPrincipal: () => null }));

import * as list from '../watches';
import * as item from './[id]';
import * as runs from './[id]/runs';

describe('watches routes', () => {
  beforeEach(() => {
    denial.mockReset();
    denial.mockReturnValue(new Response('{"error":"Forbidden"}', { status: 403 }));
  });

  it('return 403 and check AGENT_WATCHES on every route and method', async () => {
    const ctx: any = { params: { id: 'w1' }, request: new Request('http://x/', { method: 'PATCH', body: '{}' }), url: new URL('http://x/') };
    for (const handler of [list.GET, item.PATCH, item.DELETE, runs.GET]) {
      denial.mockClear();
      expect((await handler(ctx)).status).toBe(403);
      expect(denial).toHaveBeenCalledTimes(1);
      expect(denial).toHaveBeenCalledWith('AGENT_WATCHES');
    }
  });
});
