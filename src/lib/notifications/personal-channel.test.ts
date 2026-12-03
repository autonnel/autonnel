import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = vi.hoisted(() => ({ docs: new Map<string, unknown>() }));
vi.mock('@/lib/config/get-config', () => ({
  getConfig: async (key: string) => structuredClone(store.docs.get(key)),
  setConfigPath: async (key: string, path: string[], value: unknown) => {
    const doc = (store.docs.get(key) as Record<string, unknown>) ?? {};
    doc[path[0]!] = value;
    store.docs.set(key, doc);
  },
  deleteConfigPath: async (key: string, path: string[]) => {
    const doc = store.docs.get(key) as Record<string, unknown> | undefined;
    if (doc) delete doc[path[0]!];
  },
}));

import {
  clearPersonalChannel,
  getPersonalChannel,
  getPersonalChannels,
  maskPersonalChannel,
  personalChannelSchema,
  setPersonalChannel,
  toDeliveryChannel,
} from './personal-channel';

const FEISHU = 'https://open.feishu.cn/open-apis/bot/v2/hook/abcd1234';

beforeEach(() => store.docs.clear());

describe('personal channel', () => {
  it('accepts email, Feishu bot and Slack, and nothing else', () => {
    expect(personalChannelSchema.safeParse({ type: 'email', address: 'a@b.co' }).success).toBe(true);
    expect(personalChannelSchema.safeParse({ type: 'feishu', webhookUrl: FEISHU, secret: '' }).data).toEqual({ type: 'feishu', webhookUrl: FEISHU });
    expect(personalChannelSchema.safeParse({ type: 'slack', webhookUrl: 'https://hooks.slack.com/services/x' }).success).toBe(true);
    expect(personalChannelSchema.safeParse({ type: 'feishu', webhookUrl: 'https://evil.test/open-apis/bot/v2/hook/x' }).success).toBe(false);
    expect(personalChannelSchema.safeParse({ type: 'slack', webhookUrl: 'http://hooks.slack.com/x' }).success).toBe(false);
    expect(personalChannelSchema.safeParse({ type: 'webhook', url: 'https://x.test' }).success).toBe(false);
  });

  it('stores channels per user, encrypted, and clears one without touching others', async () => {
    await setPersonalChannel('u1', { type: 'feishu', webhookUrl: FEISHU, secret: 's3cret' });
    await setPersonalChannel('u2', { type: 'email', address: 'b@c.co' });
    expect(JSON.stringify(store.docs.get('notifications.personal_channels'))).not.toContain('abcd1234');
    expect(await getPersonalChannel('u1')).toEqual({ type: 'feishu', webhookUrl: FEISHU, secret: 's3cret' });
    await clearPersonalChannel('u1');
    expect(await getPersonalChannel('u1')).toBeNull();
    expect([...(await getPersonalChannels(['u1', 'u2'])).keys()]).toEqual(['u2']);
  });

  it('masks hook credentials and maps to a delivery channel', () => {
    expect(maskPersonalChannel({ type: 'feishu', webhookUrl: FEISHU, secret: 'x' })).toEqual({ type: 'feishu', webhookUrl: '••••1234', hasSecret: true });
    expect(toDeliveryChannel({ type: 'email', address: 'a@b.co' })).toEqual({ type: 'email', recipients: ['a@b.co'] });
  });
});
