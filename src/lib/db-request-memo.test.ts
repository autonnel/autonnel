import { describe, it, expect, vi } from 'vitest';
import { enableRequestMemo, requestMemo, runWithRequestDb } from './db';

describe('requestMemo', () => {
  it('loads once per key inside an opted-in request scope', async () => {
    const load = vi.fn(async () => 'row');
    await runWithRequestDb(async () => {
      enableRequestMemo();
      expect(await Promise.all([requestMemo('k', load), requestMemo('k', load)])).toEqual(['row', 'row']);
    });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('does not memoize without opt-in or across requests', async () => {
    const load = vi.fn(async () => 'row');
    await runWithRequestDb(async () => {
      await requestMemo('k', load);
      await requestMemo('k', load);
    });
    await runWithRequestDb(async () => {
      enableRequestMemo();
      await requestMemo('k', load);
    });
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('retries after a failed load', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue('row');
    await runWithRequestDb(async () => {
      enableRequestMemo();
      await expect(requestMemo('k', load)).rejects.toThrow('down');
      expect(await requestMemo('k', load)).toBe('row');
    });
    expect(load).toHaveBeenCalledTimes(2);
  });
});
