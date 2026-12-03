import { describe, expect, it, vi } from 'vitest';

const { entries, warn } = vi.hoisted(() => ({
  entries: [] as Array<{ pluginName: string; orderFacts: (...args: any[]) => Promise<any> }>,
  warn: vi.fn(),
}));

vi.mock('@/lib/plugins/registry', () => ({ getPluginOrderFacts: () => entries }));
vi.mock('@/composition/plugin-runtime', () => ({ makePluginRuntime: (name: string) => ({ name }) }));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ warn, error: vi.fn(), info: vi.fn() }) }));

import { loadPluginOrderFacts } from './order-facts';

const order = { saleRef: 'S1', paymentProvider: 'COD' };
const locals = {};

describe('loadPluginOrderFacts', () => {
  it('concatenates in order and skips a plugin that throws', async () => {
    entries.length = 0;
    const b = vi.fn().mockRejectedValue(new Error('boom'));
    entries.push(
      { pluginName: 'a', orderFacts: async () => [{ label: 'cod_address', value: '1 Main St' }] },
      { pluginName: 'b', orderFacts: b },
      { pluginName: 'c', orderFacts: async () => [{ label: 'x', value: 'y' }] },
    );
    const facts = await loadPluginOrderFacts(order, locals);
    expect(facts).toEqual([
      { label: 'cod_address', value: '1 Main St' },
      { label: 'x', value: 'y' },
    ]);
    expect(b).toHaveBeenCalledWith({ name: 'b' }, order);
    expect(warn).toHaveBeenCalled();
  });

  it('drops non-https href and keeps https href', async () => {
    entries.length = 0;
    entries.push({
      pluginName: 'a',
      orderFacts: async () => [
        { label: 'bad', value: 'v', href: 'javascript:alert(1)' },
        { label: 'http', value: 'v', href: 'http://example.com' },
        { label: 'good', value: 'v', href: 'https://maps.google.com/x' },
      ],
    });
    expect(await loadPluginOrderFacts(order, locals)).toEqual([
      { label: 'bad', value: 'v' },
      { label: 'http', value: 'v' },
      { label: 'good', value: 'v', href: 'https://maps.google.com/x' },
    ]);
  });

  it('returns an empty list when a plugin returns a non-array', async () => {
    entries.length = 0;
    entries.push({ pluginName: 'a', orderFacts: async () => undefined });
    expect(await loadPluginOrderFacts(order, locals)).toEqual([]);
  });
});
