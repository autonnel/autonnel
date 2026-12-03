import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuditEntryInput } from '@/lib/audit/types';

const h = vi.hoisted(() => ({
  entries: [] as AuditEntryInput[],
  store: new Map<string, unknown>(),
  failWrite: false,
}));
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: (entry: AuditEntryInput) => h.entries.push(entry),
}));
vi.mock('@/lib/config/get-config', () => ({
  getConfig: async (key: string) => h.store.get(key),
  readStoredConfig: async (key: string) => h.store.get(key) ?? null,
  setConfig: async (key: string, value: unknown) => {
    if (h.failWrite) throw new Error('db down');
    h.store.set(key, value);
  },
  deleteConfig: async (key: string) => {
    h.store.delete(key);
  },
}));
vi.mock('@/lib/services/credentials-crypto', () => ({
  encryptCredentials: (v: unknown) => `enc:${JSON.stringify(v)}`,
  decryptCredentials: (v: string) => JSON.parse(v.slice(4)),
}));

import { setAgentModelName } from '@/lib/config/keys';
import { saveAgentAccess } from '@/composition/agent-access-settings';
import { getProbeSecret, rotateProbeSecret } from '@/lib/agent/probe/secret';

beforeEach(() => {
  h.entries.length = 0;
  h.store.clear();
  h.failWrite = false;
});

describe('agent settings audit', () => {
  it('agent.settings_changed for the model, nothing when it is unchanged or the write fails', async () => {
    h.store.set('agent.model', 'cf');
    await setAgentModelName('claude');
    await setAgentModelName('claude');
    h.failWrite = true;
    await expect(setAgentModelName('gpt')).rejects.toThrow();
    expect(h.entries).toEqual([
      expect.objectContaining({
        action: 'agent.settings_changed',
        entityType: 'agent_settings',
        changes: [{ field: 'model', before: 'cf', after: 'claude' }],
      }),
    ]);
  });

  it('agent.access_changed with switches, instructions and tool notes', async () => {
    await saveAgentAccess({ mcpEnabled: true, restEnabled: false, instructions: 'Always pass funnelId', toolNotes: { list_pages: 'Only live ones' } });
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({ action: 'agent.access_changed', entityType: 'agent_settings' });
    expect(h.entries[0].changes).toEqual([
      { field: 'restEnabled', before: true, after: false },
      { field: 'instructions', before: '', after: 'Always pass funnelId' },
      { field: 'toolNotes.list_pages', before: null, after: 'Only live ones' },
    ]);
  });

  it('agent.probe_key_rotated on rotation only, never with the key', async () => {
    await getProbeSecret();
    expect(h.entries).toEqual([]);
    const secret = await rotateProbeSecret();
    expect(h.entries).toEqual([expect.objectContaining({ action: 'agent.probe_key_rotated', entityType: 'agent_settings' })]);
    expect(JSON.stringify(h.entries)).not.toContain(secret);
  });
});
