import { describe, it, expect, beforeEach } from 'vitest';
import { registerPlugins } from '@/integration/register-plugins';
import { knownAgentToolNames } from '../tool-names';
import { CORE_GUIDE_KEYS, GUIDE_MAX_BYTES, coreGuides, getGuide, listGuides, parseGuide, pluginGuideKey } from './index';
import { memoryAgentTools } from '../memory/tools';

beforeEach(() => registerPlugins([], { checkEngines: false }));

describe('built-in guides', () => {
  it('ships the eleven guides, each with a title, a summary and a body under 6 KB', () => {
    expect(CORE_GUIDE_KEYS).toEqual([
      'overview',
      'funnels-and-steps',
      'pages-and-domains',
      'checkout-and-payments',
      'upsells',
      'ab-tests',
      'analytics-metrics',
      'ads-and-attribution',
      'watches-and-goals',
      'orders-and-fulfillment',
      'permissions',
    ]);
    const guides = coreGuides();
    expect(guides.map((g) => g.key)).toEqual(CORE_GUIDE_KEYS);
    for (const g of guides) {
      expect(g.title, g.key).not.toBe('');
      expect(g.summary.length, g.key).toBeGreaterThan(0);
      expect(g.summary.length, g.key).toBeLessThanOrEqual(160);
      expect(g.body.trim().length, g.key).toBeGreaterThan(200);
      expect(new TextEncoder().encode(g.body).length, g.key).toBeLessThan(GUIDE_MAX_BYTES);
      expect(g.body, g.key).not.toContain('—');
    }
  });

  it('names only tools that exist', () => {
    const known = new Set(knownAgentToolNames());
    for (const g of coreGuides()) {
      const named = [...g.body.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]!);
      const unknown = named.filter((name) => !known.has(name));
      expect(unknown, `${g.key} names unknown tools`).toEqual([]);
    }
  });

  it('parses frontmatter and refuses a file without it', () => {
    expect(parseGuide('k', '---\ntitle: T\nsummary: S\n---\n\nBody')).toEqual({ key: 'k', title: 'T', summary: 'S', body: 'Body' });
    expect(() => parseGuide('k', 'Body')).toThrow('Guide k has no frontmatter');
  });
});

describe('plugin guides', () => {
  it('lists a plugin guide under its plugin prefix and reads it', () => {
    registerPlugins(
      [{ name: '@autonnel/plugin-ad-journey', version: '1.0.0', agentGuides: [{ key: 'flows', title: 'Flows', summary: 'Store vs affiliate', body: 'How flows work.' }] }],
      { checkEngines: false },
    );
    expect(pluginGuideKey('@autonnel/plugin-ad-journey', 'flows')).toBe('ad-journey/flows');
    expect(listGuides().map((g) => g.key)).toContain('ad-journey/flows');
    expect(getGuide('ad-journey/flows')?.body).toBe('How flows work.');
  });

  it('read_note returns a built-in guide body', async () => {
    const tools = memoryAgentTools({
      principal: { kind: 'user', userId: 'u1', tenantId: 't', permissions: { has: () => true } } as never,
      visible: { all: true },
      repository: () => ({}) as never,
      notes: () => ({}) as never,
      suggestions: () => ({}) as never,
      viewer: () => ({}) as never,
      guides: listGuides,
      conversationId: () => null,
    });
    const out = (await tools.find((t) => t.name === 'read_note')!.run({ id: 'guide:overview' })) as { body: string };
    expect(out.body).toBe(getGuide('overview')!.body);
  });
});
