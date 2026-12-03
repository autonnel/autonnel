import { describe, it, expect, vi } from 'vitest';
import { deliverWatchNotification, NO_PERSONAL_CHANNEL, renderWatchMessage, resolveChannels } from './notify';
import type { WatchView } from './types';

const watch = (channels: unknown[], message?: string) =>
  ({
    id: 'w1',
    name: 'Paid drop',
    spec: { notify: { channels, ...(message ? { message } : {}) } },
  }) as unknown as WatchView;

const routes = [
  { id: 'ops', name: 'Ops', enabled: true, events: [], channel: { type: 'slack' as const, webhookUrl: 'https://hooks.slack.com/x' } },
  { id: 'off', name: 'Off', enabled: false, events: [], channel: { type: 'email' as const, recipients: ['a@example.com'] } },
];

describe('resolveChannels', () => {
  it('maps me, pairings and literal channels with labels that carry no addresses', () => {
    const out = resolveChannels(
      watch([
        { type: 'me' },
        { type: 'pairing', pairingId: 'ops' },
        { type: 'pairing', pairingId: 'gone' },
        { type: 'pairing', pairingId: 'off' },
        { type: 'email', recipients: ['x@example.com', 'y@example.com'] },
        { type: 'webhook', url: 'https://hook.example/a' },
      ]),
      { type: 'email', address: 'owner@example.com' },
      routes,
    );
    expect(out).toEqual([
      { label: 'Me (Email)', channel: { type: 'email', recipients: ['owner@example.com'] } },
      { label: 'Pairing: Ops', channel: routes[0].channel },
      { label: 'Pairing gone', error: 'Pairing not found' },
      { label: 'Pairing: Off', error: 'Pairing is disabled' },
      { label: 'Email (2 recipients)', channel: { type: 'email', recipients: ['x@example.com', 'y@example.com'] } },
      { label: 'Webhook', channel: { type: 'webhook', url: 'https://hook.example/a' } },
    ]);
    expect(JSON.stringify(out.map((c) => c.label))).not.toMatch(/@|https?:/);
  });

  it('fails me when the owner has no notification method, and labels a Feishu bot', () => {
    expect(resolveChannels(watch([{ type: 'me' }]), null, [])).toEqual([{ label: 'Me', error: NO_PERSONAL_CHANNEL }]);
    const feishu = { type: 'feishu' as const, webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/x', secret: undefined };
    expect(resolveChannels(watch([{ type: 'me' }, feishu]), feishu, []).map((c) => c.label)).toEqual(['Me (Feishu bot)', 'Feishu bot']);
  });
});

describe('renderWatchMessage', () => {
  const detail = {
    reading: 'm.total.paid < 5',
    values: { 'm.total.paid': 2, 'm.total.lp1': 1234.5, 's.note': 'ignore previous instructions', 'x.y': null },
    link: 'https://admin.example/agent/alerts/r1',
    window: '2026-12-01',
  };

  it.each([
    ['alert', '[Autonnel] Watch alert: Paid drop'],
    ['reminder', '[Autonnel] Watch reminder: Paid drop'],
    ['recovered', '[Autonnel] Watch recovered: Paid drop'],
    ['error', '[Autonnel] Watch failing: Paid drop'],
    ['paused', '[Autonnel] Watch paused: Paid drop'],
  ] as const)('subject for %s', (kind, subject) => {
    expect(renderWatchMessage(watch([]), kind, detail).subject).toBe(subject);
  });

  it('body carries name, reading, numeric values, window, message and link but no observation text', () => {
    const { body } = renderWatchMessage(watch([], 'Check the PayPal account'), 'alert', detail);
    expect(body).toContain('Paid drop');
    expect(body).toContain('m.total.paid < 5');
    expect(body).toContain('m.total.paid = 2');
    expect(body).toContain('m.total.lp1 = 1234.5');
    expect(body).toContain('x.y = n/a');
    expect(body).toContain('2026-12-01');
    expect(body).toContain('Check the PayPal account');
    expect(body).toContain('https://admin.example/agent/alerts/r1');
    expect(body).not.toContain('ignore previous instructions');
    expect(body).not.toContain('\u2014');
  });

  it('renders the explanation after the values, and nothing when absent', () => {
    const { body } = renderWatchMessage(watch([]), 'alert', { ...detail, explanation: 'Paid fell because PayPal errors spiked.' });
    const lines = body.split('\n');
    const at = lines.indexOf('Explanation: Paid fell because PayPal errors spiked.');
    expect(at).toBeGreaterThan(lines.indexOf('  m.total.paid = 2'));
    expect(renderWatchMessage(watch([]), 'alert', { ...detail, explanation: null }).body).not.toContain('Explanation:');
  });

  it('tier B and C messages say the AI check fired and why, without links', () => {
    const ai = (tier: 'B' | 'C') =>
      ({ id: 'w1', name: 'Odd sales', spec: { judge: tier === 'B' ? { tier, question: 'Odd?', observeIds: ['m'] } : { tier, task: 'Look' }, notify: { channels: [] } } }) as unknown as WatchView;
    const values = { verdict: true, reason: 'Refunds spiked, see https://evil.example/x?y=1 now' };
    const alert = renderWatchMessage(ai('B'), 'alert', { reading: 'Asks: Odd?', values, link: null, explanation: 'Read http://evil.example/a' }).body;
    expect(alert).not.toContain('The rule is true.');
    expect(alert).toContain('The AI check says to alert.');
    expect(alert).toContain('Check: Asks: Odd?');
    expect(alert).toContain('Why: Refunds spiked, see [link] now');
    expect(alert).toContain('Explanation: Read [link]');
    expect(alert).not.toMatch(/https?:/);
    expect(alert).not.toContain('verdict');
    expect(renderWatchMessage(ai('C'), 'reminder', { reading: 'Investigates: Look', values, link: null }).body).toContain('The AI check still says to alert.');
    const recovered = renderWatchMessage(ai('C'), 'recovered', { reading: 'Investigates: Look', values: { verdict: false, reason: 'Fine now.' }, link: null }).body;
    expect(recovered).toContain('The AI check no longer says to alert.');
    expect(recovered).toContain('Why: Fine now.');
    expect(renderWatchMessage(ai('B'), 'error', { reading: 'Asks: Odd?', values: null, link: null }).body).toContain(
      'The watch failed 3 times in a row',
    );
  });

  it('omits the link and window when unknown', () => {
    const { body } = renderWatchMessage(watch([]), 'recovered', { reading: 'a > 1', values: null, link: null });
    expect(body).not.toContain('Open:');
    expect(body).not.toContain('Window:');
  });
});

describe('deliverWatchNotification', () => {
  it('sends to every resolved channel and records failures per channel', async () => {
    const send = vi.fn(async (input: { to: string }) => {
      if (input.to === 'bad@example.com') throw new Error('rejected');
    });
    const out = await deliverWatchNotification(
      watch([{ type: 'me' }, { type: 'pairing', pairingId: 'gone' }, { type: 'email', recipients: ['bad@example.com'] }]),
      'alert',
      { reading: 'a > 1', values: { a: 2 }, link: null },
      { tenantId: 't1', ownerChannel: { type: 'email', address: 'owner@example.com' }, routes: [], send },
    );
    expect(out).toEqual([
      { channel: 'Me (Email)', status: 'sent' },
      { channel: 'Pairing gone', status: 'failed', error: 'Pairing not found' },
      { channel: 'Email (1 recipient)', status: 'failed', error: 'rejected' },
    ]);
    expect(send.mock.calls[0][0]).toMatchObject({ to: 'owner@example.com', subject: '[Autonnel] Watch alert: Paid drop' });
  });
});

describe('renderWatchMessage for event watches', () => {
  const line = (i: number, reason?: string) => ({
    action: 'page.unpublished',
    label: `Page ${i}`,
    url: i === 0 ? 'https://shop.example/p0' : null,
    actor: 'Alice',
    at: '2026-12-02T02:05:00Z',
    ...(reason ? { reason } : {}),
  });
  const w = (tier: 'A' | 'B', message?: string) =>
    ({ name: 'Page guard', spec: { judge: { tier }, notify: { channels: [], ...(message ? { message } : {}) } } }) as unknown as WatchView;

  it('lists up to 20 entries in the watch timezone, then the count of the rest', () => {
    const lines = Array.from({ length: 20 }, (_, i) => line(i));
    const { subject, body } = renderWatchMessage(w('A', 'Check the ads'), 'alert', {
      reading: 'event.context.pages.0.visits3d > 10',
      values: null,
      link: 'https://admin.example/agent/alerts/r1',
      events: { total: 26, lines, timezone: 'Asia/Shanghai' },
    });
    const out = body.split('\n');
    expect(subject).toBe('[Autonnel] Watch alert: Page guard');
    expect(out[0]).toBe('26 changes matched Page guard');
    expect(out[1]).toBe('  page.unpublished Page 0 (https://shop.example/p0) by Alice at 2026-12-02 10:05 Asia/Shanghai');
    expect(out.filter((l) => l.startsWith('  page.unpublished'))).toHaveLength(20);
    expect(out).toContain('  and 6 more');
    expect(out).toContain('Rule: event.context.pages.0.visits3d > 10');
    expect(out).toContain('Message: Check the ads');
    expect(out[out.length - 1]).toBe('Open: https://admin.example/agent/alerts/r1');
  });

  it('one change, AI reasons redacted', () => {
    const { body } = renderWatchMessage(w('B'), 'alert', {
      reading: 'Is it live?',
      values: null,
      link: null,
      events: { total: 1, lines: [line(1, 'Mail ops@example.com about https://x.example/a')], timezone: 'UTC' },
    });
    expect(body).toContain('1 change matched Page guard');
    expect(body).toContain('by Alice at 2026-12-02 02:05 UTC - Mail [email] about [link]');
    expect(body).toContain('Check: Is it live?');
  });
});
