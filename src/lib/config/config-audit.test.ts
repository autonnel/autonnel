import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuditEntryInput } from '@/lib/audit/types';

const h = vi.hoisted(() => ({
  entries: [] as AuditEntryInput[],
  store: new Map<string, { value: unknown; isSecret: boolean }>(),
  readFails: false,
}));
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: (entry: AuditEntryInput) => h.entries.push(entry),
}));
vi.mock('@/composition/make-platform', () => ({
  makePlatform: () => ({
    getEffectiveConfig: { get: async (key: string) => h.store.get(key)?.value },
    setConfig: {
      set: async (key: string, value: unknown) => {
        if (value === null) h.store.delete(key);
        else h.store.set(key, { value, isSecret: false });
      },
    },
    readConfigEntry: async (key: string) => {
      if (h.readFails) throw new Error('db down');
      return h.store.get(key) ?? null;
    },
  }),
}));

import { setConfig, deleteConfig, setConfigPath } from './get-config';
import { INTERNAL_CONFIG_KEYS, CONFIG_KEYS_WITH_OWN_ENTRY, withConfigAuditGroup } from './config-audit';
import { PAGE_DOMAIN_BACKFILL_MARKER_KEY, PAGE_DEFAULT_DOMAIN_BACKFILL_MARKER_KEY } from '@/modules/authoring/application/backfill-page-domains';
import { ConfigKeys } from './keys';

beforeEach(() => {
  h.entries.length = 0;
  h.store.clear();
  h.readFails = false;
});

describe('config.changed', () => {
  it('records the before value from the store and the new value', async () => {
    h.store.set('localization.timezone', { value: 'UTC', isSecret: false });
    await setConfig('localization.timezone', 'Asia/Tokyo');
    expect(h.entries).toEqual([
      expect.objectContaining({
        action: 'config.changed',
        entityType: 'config',
        entityId: 'localization.timezone',
        changes: [{ field: 'localization.timezone', before: 'UTC', after: 'Asia/Tokyo' }],
      }),
    ]);
  });

  it('records nothing when the value did not change', async () => {
    h.store.set('localization.timezone', { value: 'UTC', isSecret: false });
    await setConfig('localization.timezone', 'UTC');
    expect(h.entries).toEqual([]);
  });

  it('redacts secret keys and never stores the value', async () => {
    await setConfig(ConfigKeys.CF_BROWSER_RENDERING_API_TOKEN.key, 'tok-123456');
    await setConfig(ConfigKeys.GOOGLE_MAPS_SERVICE_ACCOUNT.key, '{"private_key":"pk"}');
    expect(h.entries.map((e) => e.changes)).toEqual([
      [{ field: 'cf.browser_rendering.api_token', before: '[redacted]', after: '[redacted]' }],
      [{ field: 'google_maps.service_account', before: '[redacted]', after: '[redacted]' }],
    ]);
    expect(JSON.stringify(h.entries)).not.toMatch(/tok-123456|pk/);
  });

  it('redacts entries stored as secret', async () => {
    h.store.set('custom.thing', { value: 'old', isSecret: true });
    await setConfig('custom.thing', 'new');
    expect(h.entries[0].changes).toEqual([{ field: 'custom.thing', before: '[redacted]', after: '[redacted]' }]);
  });

  it('diffs documents per field and redacts nested secret fields', async () => {
    h.store.set('llm.models', {
      value: [{ type: 'text', name: 'claude', provider: 'anthropic', apiKey: 'sk-old' }],
      isSecret: false,
    });
    await setConfig('llm.models', [
      { type: 'text', name: 'claude', provider: 'anthropic', apiKey: 'sk-new' },
      { type: 'text', name: 'gpt', provider: 'openai', apiKey: 'sk-gpt' },
    ]);
    const changes = h.entries[0].changes!;
    expect(changes).toContainEqual({ field: 'llm.models.claude.apiKey', before: '[redacted]', after: '[redacted]' });
    expect(changes).toContainEqual({ field: 'llm.models.gpt.provider', before: null, after: 'openai' });
    expect(changes).toContainEqual({ field: 'llm.models.gpt.apiKey', before: '[redacted]', after: '[redacted]' });
    expect(JSON.stringify(h.entries)).not.toMatch(/sk-/);
  });

  it('records a cleared setting and a path write', async () => {
    h.store.set('site.noindex', { value: true, isSecret: false });
    await deleteConfig('site.noindex');
    await setConfigPath('recall.settings', ['steps', 'first'], 30);
    expect(h.entries[0]).toMatchObject({ summary: 'Cleared setting site.noindex', changes: [{ field: 'site.noindex', before: true, after: null }] });
    expect(h.entries[1].changes).toEqual([{ field: 'recall.settings.steps.first', before: null, after: 30 }]);
  });

  it('skips internal bookkeeping keys and keys that have their own entries', async () => {
    for (const key of [...INTERNAL_CONFIG_KEYS, ...CONFIG_KEYS_WITH_OWN_ENTRY]) await setConfig(key, 'x');
    expect(h.entries).toEqual([]);
    expect(INTERNAL_CONFIG_KEYS).toContain(PAGE_DOMAIN_BACKFILL_MARKER_KEY);
    expect(INTERNAL_CONFIG_KEYS).toContain(PAGE_DEFAULT_DOMAIN_BACKFILL_MARKER_KEY);
    expect(INTERNAL_CONFIG_KEYS).toContain(ConfigKeys.NOTIFICATIONS_CONVERSION_ANALYSIS_LAST_RUN_AT.key);
    expect(CONFIG_KEYS_WITH_OWN_ENTRY).toContain(ConfigKeys.AGENT_ACCESS.key);
  });

  it('still writes the setting when the before read fails', async () => {
    h.readFails = true;
    const warn = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await setConfig('localization.timezone', 'UTC');
    expect(h.store.get('localization.timezone')?.value).toBe('UTC');
    expect(h.entries[0].changes).toEqual([{ field: 'localization.timezone', before: null, after: 'UTC' }]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('config before value not read'));
    warn.mockRestore();
  });

  it('a group of writes is one entry', async () => {
    await withConfigAuditGroup('Browser Rendering', async () => {
      await setConfig(ConfigKeys.CF_BROWSER_RENDERING_ACCOUNT_ID.key, 'acc');
      await setConfig(ConfigKeys.CF_BROWSER_RENDERING_API_TOKEN.key, 'tok');
    });
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'config.changed',
      entityId: 'cf.browser_rendering.account_id',
      summary: 'Changed Browser Rendering settings',
      changes: [
        { field: 'cf.browser_rendering.account_id', before: null, after: 'acc' },
        { field: 'cf.browser_rendering.api_token', before: '[redacted]', after: '[redacted]' },
      ],
    });
  });

  it('a group records the writes that happened even when it throws later', async () => {
    await expect(withConfigAuditGroup('Ads', async () => {
      await setConfig('ads.facebook.app_id', 'a1');
      throw new Error('bad input');
    })).rejects.toThrow('bad input');
    expect(h.entries).toHaveLength(1);
  });
});
