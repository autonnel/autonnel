import { describe, it, expect, vi, afterEach } from 'vitest';

// Audit rows are covered by the *.audit tests; here they would only hit the dummy test database.
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: () => undefined,
}));
import { z } from 'zod';
import { PermissionSet } from '@/modules/shared-kernel/permission-set';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import type { VisibleFunnels } from '@/lib/plugins/types';
import type { Principal } from '@/modules/shared-kernel/principal';

const state = vi.hoisted(() => ({
  defs: [] as any[],
  notes: {} as Record<string, string>,
  seenKnown: [] as string[][],
}));

vi.mock('@/composition/mcp/tools', () => ({
  allToolDefinitions: () => state.defs,
  toolGroups: () => [{ label: 'Core', tools: state.defs }],
}));
vi.mock('@/lib/config/get-config', () => ({ setConfig: async () => {}, getConfig: async () => null, readStoredConfig: async () => null }));
vi.mock('@/composition/plugin-runtime', () => ({
  makePluginRuntime: (pluginName: string) => ({ pluginName }),
}));
vi.mock('@/lib/agent-access/config', async (orig) => ({
  ...(await orig<typeof import('@/lib/agent-access/config')>()),
  getAgentAccess: async (known: string[]) => {
    state.seenKnown.push(known);
    return { mcpEnabled: true, restEnabled: true, instructions: '', toolNotes: state.notes };
  },
}));

import { buildAgentTools, knownAgentToolNames, pluginToolName } from './tools';
import { MEMORY_TOOL_NAMES, WATCH_TOOL_NAMES } from './tool-names';
import { ToolAccessError } from './loop';
import { McpRequestError } from '@/composition/mcp/tool-errors';
import { PageLockedError, PAGE_LOCKED_MESSAGE } from '@/lib/pages/page-lock';
import { TagValidationError } from '@/lib/funnels/tags';
import { registerPlugins } from '@/integration/register-plugins';
import { resetUiAndPolicyRegistry } from '@/lib/plugins/registry';
import { saveAgentAccess } from '@/composition/agent-access-settings';

const principal = (features: string[]): Principal => ({
  kind: 'user',
  userId: 'u1',
  tenantId: 't1',
  permissions: PermissionSet.of(features.map(toFeatureKey)),
});

const def = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  title: name,
  description: `${name} desc`,
  requiredFeature: 'ORDERS',
  writeAccess: false,
  inputSchema: z.object({}),
  handler: async () => ({ ok: name }),
  ...extra,
});

const all = { all: true } as const;

afterEach(() => {
  state.defs = [];
  state.notes = {};
  state.seenKnown = [];
  resetUiAndPolicyRegistry();
});

const names = (tools: { name: string }[]) => tools.map((t) => t.name);

describe('buildAgentTools', () => {
  it('includes write tools tagged as writes with their definition title', async () => {
    state.defs = [
      def('list_orders'),
      def('set_order_tags', { writeAccess: true, title: 'Set order tags' }),
      def('delete_page', { writeAccess: true, title: 'Delete page' }),
      def('remove_domain', { writeAccess: true }),
    ];
    const tools = await buildAgentTools({ principal: principal(['ORDERS']), visible: all, locals: {} });
    expect(names(tools)).toEqual(['list_orders', 'set_order_tags', 'delete_page', 'remove_domain']);
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(byName.list_orders.kind).toBe('read');
    expect(byName.set_order_tags).toMatchObject({ kind: 'write', title: 'Set order tags', destructive: false });
    expect(byName.delete_page).toMatchObject({ kind: 'write', destructive: true });
    expect(byName.remove_domain).toMatchObject({ kind: 'write', destructive: true });
  });

  it('tags every tool built from a writeAccess definition as a write', async () => {
    state.defs = Array.from({ length: 6 }, (_, i) => def(`tool_${i}`, { writeAccess: i % 2 === 0 }));
    const tools = await buildAgentTools({ principal: principal(['ORDERS']), visible: all, locals: {} });
    for (const tool of tools) {
      const source = state.defs.find((d) => d.name === tool.name);
      expect(tool.kind).toBe(source.writeAccess ? 'write' : 'read');
    }
  });

  it('hides write tools without the feature or under restricted visibility unless marked', async () => {
    state.defs = [
      def('set_order_tags', { writeAccess: true }),
      def('update_funnel', { writeAccess: true, respectsFunnelVisibility: true }),
    ];
    expect(await buildAgentTools({ principal: principal(['PAGES']), visible: all, locals: {} })).toEqual([]);
    const restricted = await buildAgentTools({ principal: principal(['ORDERS']), visible: { all: false, funnelIds: ['f1'] }, locals: {} });
    expect(names(restricted)).toEqual(['update_funnel']);
  });

  it('wraps a core preview with locals and maps McpRequestError', async () => {
    const preview = vi.fn(async () => ({ changes: [{ field: 'tags', before: 'a', after: 'b' }] }));
    const locals = { x: 1 };
    state.defs = [
      def('set_order_tags', { writeAccess: true, preview }),
      def('update_page', { writeAccess: true, preview: async () => { throw new McpRequestError('PAGE_LOCKED: locked'); } }),
      def('delete_page', { writeAccess: true }),
    ];
    const [tags, page, del] = await buildAgentTools({ principal: principal(['ORDERS']), visible: all, locals });
    expect(await tags.preview!({ id: 'o1' })).toEqual({ changes: [{ field: 'tags', before: 'a', after: 'b' }] });
    expect(preview).toHaveBeenCalledWith({ id: 'o1' }, { locals });
    await expect(page.preview!({})).rejects.toBeInstanceOf(ToolAccessError);
    expect(del.preview).toBeUndefined();
  });

  it('tags plugin write tools as writes, destructive on the unprefixed name', async () => {
    const preview = vi.fn(async () => ({ changes: [] }));
    registerPlugins(
      [
        {
          name: '@autonnel/plugin-ad-journey',
          version: '1.0.0',
          features: [{ id: 'adjourney', label: 'v', description: 'd' }],
          agentTools: [
            { name: 'report', title: 'Report', description: 'd', requiredFeature: 'adjourney', inputSchema: z.object({}), handler: async () => ({}) },
            { name: 'remove_rule', title: 'Remove rule', description: 'd', requiredFeature: 'adjourney', writeAccess: true, inputSchema: z.object({}), handler: async () => ({}), preview },
          ],
        },
      ],
      { checkEngines: false },
    );
    const tools = await buildAgentTools({ principal: principal(['ADJOURNEY']), visible: all, locals: {} });
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(byName.ad_journey_report.kind).toBe('read');
    expect(byName.ad_journey_remove_rule).toMatchObject({ kind: 'write', title: 'Remove rule', destructive: true });
    await byName.ad_journey_remove_rule.preview!({ a: 1 });
    expect(preview).toHaveBeenCalledWith({ a: 1 }, { runtime: { pluginName: '@autonnel/plugin-ad-journey' }, userId: 'u1' });
  });

  it('excludes tools the principal lacks the feature for', async () => {
    state.defs = [def('list_orders'), def('list_pages', { requiredFeature: 'PAGES' })];
    const tools = await buildAgentTools({ principal: principal(['PAGES']), visible: all, locals: {} });
    expect(names(tools)).toEqual(['list_pages']);
  });

  it('skips tools whose isAvailable returns false', async () => {
    state.defs = [
      def('probe_url'),
      def('render_page', { isAvailable: async () => false }),
      def('get_stats', { isAvailable: async () => true }),
      def('sync_hidden', { isAvailable: () => false }),
      def('broken', { isAvailable: async () => { throw new Error('config read failed'); } }),
    ];
    const tools = await buildAgentTools({ principal: principal(['ORDERS']), visible: all, locals: {} });
    expect(names(tools)).toEqual(['probe_url', 'get_stats']);
  });

  it('with restricted visibility offers only tools marked respectsFunnelVisibility', async () => {
    state.defs = [def('list_orders'), def('list_funnels', { respectsFunnelVisibility: true })];
    const tools = await buildAgentTools({
      principal: principal(['ORDERS']),
      visible: { all: false, funnelIds: ['f1'] },
      locals: {},
    });
    expect(names(tools)).toEqual(['list_funnels']);
  });

  it('prefixes plugin tool names', () => {
    expect(pluginToolName('@autonnel/plugin-ad-journey', 'report')).toBe('ad_journey_report');
  });

  it('passes a plugin runtime and userId to plugin handlers', async () => {
    const handler = vi.fn(async () => ({ rows: 1 }));
    registerPlugins(
      [
        {
          name: '@autonnel/plugin-ad-journey',
          version: '1.0.0',
          features: [{ id: 'adjourney.view', label: 'v', description: 'd' }],
          agentTools: [
            { name: 'report', title: 'Report', description: 'd', requiredFeature: 'adjourney.view', inputSchema: z.object({ a: z.string() }), handler },
          ],
        },
      ],
      { checkEngines: false },
    );
    const tools = await buildAgentTools({ principal: principal(['ADJOURNEY_VIEW']), visible: all, locals: {} });
    expect(names(tools)).toEqual(['ad_journey_report']);
    await tools[0].run({ a: 'x' });
    expect(handler).toHaveBeenCalledWith({ a: 'x' }, { runtime: { pluginName: '@autonnel/plugin-ad-journey' }, userId: 'u1' });
  });

  const registerReport = (respectsFunnelVisibility?: boolean) =>
    registerPlugins(
      [
        {
          name: '@autonnel/plugin-ad-journey',
          version: '1.0.0',
          features: [{ id: 'adjourney', label: 'v', description: 'd' }],
          agentTools: [
            { name: 'report', title: 'R', description: 'd', requiredFeature: 'adjourney', inputSchema: z.object({}), respectsFunnelVisibility, handler: async () => ({}) },
          ],
        },
      ],
      { checkEngines: false },
    );

  it('hides plugin tools when the principal lacks the feature', async () => {
    registerReport(true);
    expect(await buildAgentTools({ principal: principal(['ORDERS']), visible: all, locals: {} })).toEqual([]);
  });

  it('hides plugin tools under restricted visibility unless marked', async () => {
    const restricted: VisibleFunnels = { all: false, funnelIds: ['f1'] };
    registerReport();
    expect(await buildAgentTools({ principal: principal(['ADJOURNEY']), visible: restricted, locals: {} })).toEqual([]);
    registerReport(true);
    expect(names(await buildAgentTools({ principal: principal(['ADJOURNEY']), visible: restricted, locals: {} }))).toEqual(['ad_journey_report']);
  });

  it('rejects invalid arguments before the handler runs', async () => {
    const handler = vi.fn(async () => ({}));
    state.defs = [def('list_orders', { inputSchema: z.object({ limit: z.number() }), handler })];
    const [tool] = await buildAgentTools({ principal: principal(['ORDERS']), visible: all, locals: {} });
    await expect(tool.run({ limit: 'x' })).rejects.toBeInstanceOf(ToolAccessError);
    await expect(tool.run({ limit: 'x' })).rejects.toThrow(/limit/);
    expect(handler).not.toHaveBeenCalled();
    await tool.run({ limit: 3 });
    expect(handler).toHaveBeenCalledWith({ limit: 3 }, { locals: {} });
  });

  it('rejects invalid arguments for plugin tools too', async () => {
    const handler = vi.fn(async () => ({}));
    registerPlugins(
      [
        {
          name: '@autonnel/plugin-ad-journey',
          version: '1.0.0',
          features: [{ id: 'adjourney', label: 'v', description: 'd' }],
          agentTools: [{ name: 'report', title: 'R', description: 'd', requiredFeature: 'adjourney', inputSchema: z.object({ a: z.string() }), handler }],
        },
      ],
      { checkEngines: false },
    );
    const [tool] = await buildAgentTools({ principal: principal(['ADJOURNEY']), visible: all, locals: {} });
    await expect(tool.run({})).rejects.toBeInstanceOf(ToolAccessError);
    expect(handler).not.toHaveBeenCalled();
  });

  it('appends the operator note to a tool description', async () => {
    state.defs = [def('list_orders')];
    state.notes = { list_orders: 'Only use for EU' };
    const [tool] = await buildAgentTools({ principal: principal(['ORDERS']), visible: all, locals: {} });
    expect(tool.description).toBe('list_orders desc\n\nOperator instructions: Only use for EU');
    expect(state.seenKnown[0]).toContain('list_orders');
  });

  it('turns McpRequestError into a model-visible error', async () => {
    state.defs = [
      def('a', {
        handler: async () => {
          throw new McpRequestError('bad id');
        },
      }),
      def('b', {
        handler: async () => {
          throw new Error('boom');
        },
      }),
    ];
    const [a, b] = await buildAgentTools({ principal: principal(['ORDERS']), visible: all, locals: {} });
    await expect(a.run({})).rejects.toBeInstanceOf(ToolAccessError);
    await expect(a.run({})).rejects.toThrow('bad id');
    await expect(b.run({})).rejects.not.toBeInstanceOf(ToolAccessError);
  });

  it('keeps the user-facing message of domain errors such as a locked page', async () => {
    state.defs = [
      def('update_page', {
        writeAccess: true,
        handler: async () => {
          throw new PageLockedError(['p1']);
        },
      }),
      def('set_order_tags', {
        writeAccess: true,
        handler: async () => {
          throw new TagValidationError('Tags cannot contain commas');
        },
      }),
    ];
    const [page, tags] = await buildAgentTools({ principal: principal(['ORDERS']), visible: all, locals: {} });
    await expect(page.run({})).rejects.toBeInstanceOf(ToolAccessError);
    await expect(page.run({})).rejects.toThrow(`PAGE_LOCKED: ${PAGE_LOCKED_MESSAGE}`);
    await expect(tags.run({})).rejects.toThrow('Tags cannot contain commas');
  });

  it('turns McpRequestError from a plugin write into a model-visible error', async () => {
    registerPlugins(
      [
        {
          name: '@autonnel/plugin-ad-journey',
          version: '1.0.0',
          features: [{ id: 'adjourney', label: 'v', description: 'd' }],
          agentTools: [
            {
              name: 'remove_rule', title: 'Remove rule', description: 'd', requiredFeature: 'adjourney', writeAccess: true, inputSchema: z.object({}),
              handler: async () => { throw new McpRequestError('Rule is in use'); },
            },
            {
              name: 'save_rule', title: 'Save rule', description: 'd', requiredFeature: 'adjourney', writeAccess: true, inputSchema: z.object({}),
              handler: async () => { throw new Error('boom'); },
            },
          ],
        },
      ],
      { checkEngines: false },
    );
    const [remove, save] = await buildAgentTools({ principal: principal(['ADJOURNEY']), visible: all, locals: {} });
    await expect(remove.run({})).rejects.toBeInstanceOf(ToolAccessError);
    await expect(remove.run({})).rejects.toThrow('Rule is in use');
    await expect(save.run({})).rejects.not.toBeInstanceOf(ToolAccessError);
  });

  it('skips a plugin tool whose name collides with a core tool', async () => {
    state.defs = [def('list_orders')];
    registerPlugins(
      [{ name: 'list', version: '1.0.0', agentTools: [{ name: 'orders', title: 'T', description: 'd', requiredFeature: 'ORDERS', inputSchema: z.object({}), handler: async () => ({}) }] }],
      { checkEngines: false },
    );
    const tools = await buildAgentTools({ principal: principal(['ORDERS']), visible: all, locals: {} });
    expect(names(tools)).toEqual(['list_orders']);
    expect(knownAgentToolNames()).toEqual(['list_orders', ...WATCH_TOOL_NAMES, ...MEMORY_TOOL_NAMES]);
  });

  it('watch tools absent without AGENT_WATCHES', async () => {
    state.defs = [def('query_metric'), def('set_order_tags', { writeAccess: true })];
    const without = await buildAgentTools({ principal: principal(['ORDERS']), visible: all, locals: {} });
    expect(names(without)).toEqual(['query_metric', 'set_order_tags']);
    const withWatches = await buildAgentTools({ principal: principal(['ORDERS', 'AGENT_WATCHES']), visible: all, locals: {} });
    expect(names(withWatches)).toEqual(['query_metric', 'set_order_tags', ...WATCH_TOOL_NAMES]);
  });

  it('watch tools can be left out for scheduled watch runs', async () => {
    state.defs = [def('query_metric')];
    const tools = await buildAgentTools({ principal: principal(['ORDERS', 'AGENT_WATCHES']), visible: all, locals: {}, watchTools: false });
    expect(names(tools)).toEqual(['query_metric']);
  });

  it('watch tools validate observe tools against the caller read tools only', async () => {
    state.defs = [def('query_metric'), def('set_order_tags', { writeAccess: true })];
    const tools = await buildAgentTools({ principal: principal(['ORDERS', 'AGENT_WATCHES']), visible: all, locals: {}, linkOrigin: 'https://a.example' });
    const draft = tools.find((t) => t.name === 'draft_watch')!;
    const out = (await draft.run({
      name: 'n',
      sentence: 's',
      spec: {
        schedule: { cron: '0 9 * * *', timezone: 'UTC' },
        observe: [{ id: 'o', tool: 'set_order_tags', args: {} }],
        judge: { tier: 'A', rule: { cmp: '>', left: { path: 'o.x' }, right: { num: 1 } } },
        notify: { channels: [{ type: 'me' }] },
      },
    })) as any;
    expect(out.valid).toBe(false);
    expect(out.errors.join(' ')).toContain('set_order_tags');
  });

  it('memory tools are offered with AGENT, and never to scheduled watch runs', async () => {
    const names = async (features: string[], watchTools?: boolean) =>
      (await buildAgentTools({ principal: principal(features), visible: all, locals: {}, watchTools })).map((t) => t.name);
    expect(await names(['AGENT'])).toContain('update_core_memory');
    expect(await names(['ORDERS'])).not.toContain('update_core_memory');
    expect(await names(['AGENT'], false)).not.toContain('update_core_memory');
    expect(knownAgentToolNames()).toContain('update_core_memory');
  });

  it('goal reviews read notes but cannot write memory: no person asked for it', async () => {
    const names = (await buildAgentTools({ principal: principal(['AGENT', 'SETTINGS_AGENT']), visible: all, locals: {}, watchTools: true, memoryWrites: false })).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['read_note', 'list_notes']));
    for (const write of ['update_core_memory', 'save_note', 'update_note', 'archive_note']) expect(names).not.toContain(write);
  });

  it('knownAgentToolNames includes the watch tools', () => {
    expect(knownAgentToolNames()).toEqual(expect.arrayContaining(['draft_watch', 'save_watch', 'list_watch_runs', 'get_watch']));
  });

  it('throws on duplicate names', async () => {
    state.defs = [def('x'), def('x')];
    await expect(buildAgentTools({ principal: principal(['ORDERS']), visible: all, locals: {} })).rejects.toThrow(/Duplicate/);
  });
});

describe('agent access with plugin tools', () => {
  it('agent access save keeps a note for a plugin tool', async () => {
    registerPlugins(
      [
        {
          name: '@autonnel/plugin-ad-journey',
          version: '1.0.0',
          features: [{ id: 'adjourney', label: 'v', description: 'd' }],
          agentTools: [{ name: 'report', title: 'Report', description: 'd', requiredFeature: 'adjourney', inputSchema: z.object({}), handler: async () => ({}) }],
        },
      ],
      { checkEngines: false },
    );
    expect(knownAgentToolNames()).toContain('ad_journey_report');
    const saved = await saveAgentAccess({
      mcpEnabled: true,
      restEnabled: true,
      instructions: '',
      toolNotes: { ad_journey_report: 'note', nope: 'x' },
    });
    expect(saved.toolNotes).toEqual({ ad_journey_report: 'note' });
    expect(saved.tools.find((t) => t.name === 'ad_journey_report')?.group).toBe('Plugins');
  });
});
