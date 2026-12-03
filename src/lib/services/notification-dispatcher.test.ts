import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  safeFetch: vi.fn(async (_url: string, _init: any) => new Response('ok', { status: 200 })),
}));

vi.mock('@/lib/utils/safe-url', () => ({ safeFetch: h.safeFetch }));

import { dispatchToChannel, sendTestNotification } from './notification-dispatcher';

const msg = { tenantId: 't1', purpose: 'agent.watch', subject: 'Subject', body: 'Body' };

beforeEach(() => h.safeFetch.mockClear());

describe('dispatchToChannel', () => {
  it('dispatchToChannel routes each type', async () => {
    const send = vi.fn(async () => {});

    expect(await dispatchToChannel({ type: 'email', recipients: ['a@example.com', 'b@example.com'] }, msg, send)).toEqual({ channel: 'email', status: 'sent' });
    expect(send.mock.calls.map((c: any[]) => c[0].to)).toEqual(['a@example.com', 'b@example.com']);
    expect(send.mock.calls[0]).toMatchObject([{ subject: 'Subject', text: 'Body' }]);

    expect(await dispatchToChannel({ type: 'slack', webhookUrl: 'https://hooks.slack.com/x' }, msg, send)).toEqual({ channel: 'slack', status: 'sent' });
    expect(h.safeFetch.mock.calls[0][0]).toBe('https://hooks.slack.com/x');
    expect(JSON.parse(h.safeFetch.mock.calls[0][1].body)).toEqual({ text: 'Subject\n\nBody' });

    expect(await dispatchToChannel({ type: 'webhook', url: 'https://hook.example/a', secret: 's' }, msg, send)).toEqual({ channel: 'webhook', status: 'sent' });
    const [url, init] = h.safeFetch.mock.calls[1];
    expect(url).toBe('https://hook.example/a');
    expect(JSON.parse(init.body)).toMatchObject({ purpose: 'agent.watch', subject: 'Subject', body: 'Body' });
    expect(init.headers['X-Webhook-Signature']).toMatch(/^sha256=/);
  });

  it('fails a channel without a target', async () => {
    const send = vi.fn();
    expect(await dispatchToChannel({ type: 'slack', webhookUrl: '' }, msg, send)).toEqual({ channel: 'slack', status: 'failed', error: 'Missing slack webhook URL' });
    expect(await dispatchToChannel({ type: 'webhook', url: '' }, msg, send)).toEqual({ channel: 'webhook', status: 'failed', error: 'Missing webhook URL' });
    expect(h.safeFetch).not.toHaveBeenCalled();
  });

  it('sendTestNotification delegates with the test message', async () => {
    const send = vi.fn(async () => {});
    const out = await sendTestNotification({
      tenantId: 't1',
      pairing: { id: 'p', name: 'P', enabled: true, events: [], channel: { type: 'email', recipients: ['a@example.com'] } },
      send,
    });
    expect(out).toEqual({ channel: 'email', status: 'sent' });
    expect(send.mock.calls[0]).toMatchObject([{ subject: '[Autonnel] Test notification' }]);
  });
});
