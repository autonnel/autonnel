import { describe, expect, it } from 'vitest';
import { hasRedactedValue, redactAiText, REDACTED_VALUE, redactWatchSpec, restoreRedactedChannels } from './redact';

describe('redactAiText', () => {
  it('removes urls, bare domains and emails', () => {
    expect(redactAiText('Go to https://a.example/x?y=1 and www.b.co.uk/p, or ping ann@c.io.')).toBe('Go to [link] and [link], or ping [email].');
  });

  it('keeps numbers, decimals and plain words', () => {
    expect(redactAiText('Paid fell from 12.5 to 3 (75%) after 09:00. Checkout looks fine.')).toBe(
      'Paid fell from 12.5 to 3 (75%) after 09:00. Checkout looks fine.',
    );
  });
});

describe('redactWatchSpec and restoreRedactedChannels', () => {
  const current = {
    schedule: { cron: '*/5 * * * *', timezone: 'UTC' },
    forEach: { tool: 'list_live_pages', args: { funnelId: 'f7' }, key: 'pageId' },
    observe: [],
    judge: { tier: 'A', rule: { cmp: '>', left: { num: 1 }, right: { num: 0 } } },
    notify: {
      channels: [
        { type: 'me' },
        { type: 'slack', webhookUrl: 'https://hooks.slack.com/services/T0/B0/xyz' },
        { type: 'webhook', url: 'https://user:pw@hooks.example.com/in?token=abc', secret: 'shh' },
        { type: 'email', recipients: ['ops@example.com'] },
      ],
    },
    cooldownMinutes: 30,
  } as any;

  it('hides webhook secrets and hook credentials and keeps everything else', () => {
    const redacted = redactWatchSpec(current);
    const text = JSON.stringify(redacted);
    expect(text).not.toContain('shh');
    expect(text).not.toContain('xyz');
    expect(text).not.toContain('abc');
    expect(text).not.toContain('pw@');
    expect(redacted.notify.channels).toEqual([
      { type: 'me' },
      { type: 'slack', webhookUrl: 'https://hooks.slack.com/[redacted:1]' },
      { type: 'webhook', url: 'https://hooks.example.com/[redacted:2]', secret: '[redacted:2]' },
      { type: 'email', recipients: ['ops@example.com'] },
    ]);
    expect(redacted.forEach).toEqual(current.forEach);
    expect(redacted.cooldownMinutes).toBe(30);
    expect(current.notify.channels[2].secret).toBe('shh');
  });

  it('puts the stored values back for channels copied unchanged, in any key order', () => {
    const copy = JSON.parse(JSON.stringify(redactWatchSpec(current)));
    copy.notify.channels[2] = { secret: '[redacted:2]', url: copy.notify.channels[2].url, type: 'webhook' };
    copy.cooldownMinutes = 90;
    const restored = restoreRedactedChannels(copy, current) as any;
    expect(restored.notify.channels).toEqual(current.notify.channels);
    expect(restored.cooldownMinutes).toBe(90);
  });

  it('leaves a redacted channel that matches no stored channel as it is', () => {
    const copy = JSON.parse(JSON.stringify(redactWatchSpec(current)));
    copy.notify.channels[2].url = 'https://other.example.com/in';
    const restored = restoreRedactedChannels(copy, current) as any;
    expect(restored.notify.channels[2]).toEqual({ type: 'webhook', url: 'https://other.example.com/in', secret: '[redacted:2]' });
    expect(hasRedactedValue(restored)).toBe(true);
    expect(hasRedactedValue(current)).toBe(false);
    expect(restoreRedactedChannels('nope', current)).toBe('nope');
  });

  it('hides a Feishu bot token and secret, and restores them when copied unchanged', () => {
    const spec = { ...current, notify: { channels: [{ type: 'feishu', webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/tok123', secret: 'sig' }] } };
    const redacted = redactWatchSpec(spec);
    expect(JSON.stringify(redacted)).not.toMatch(/tok123|sig"/);
    expect(redacted.notify.channels[0]).toEqual({ type: 'feishu', webhookUrl: 'https://open.feishu.cn/[redacted:0]', secret: '[redacted:0]' });
    expect((restoreRedactedChannels(redacted, spec) as any).notify.channels[0]).toEqual(spec.notify.channels[0]);
  });

  it('drops webhook paths, which can carry the token', () => {
    const spec = { ...current, notify: { channels: [{ type: 'webhook', url: 'https://discord.com/api/webhooks/123/tok-secret' }] } };
    const text = JSON.stringify(redactWatchSpec(spec));
    expect(text).not.toContain('tok-secret');
    expect(text).not.toContain('/api/webhooks');
  });

  it('restores two channels that look alike to their own stored values', () => {
    const spec = {
      ...current,
      notify: {
        channels: [
          { type: 'slack', webhookUrl: 'https://hooks.slack.com/services/A/A/one' },
          { type: 'slack', webhookUrl: 'https://hooks.slack.com/services/B/B/two' },
          { type: 'webhook', url: 'https://h.example.com/in', secret: 'first' },
          { type: 'webhook', url: 'https://h.example.com/in', secret: 'second' },
        ],
      },
    };
    const copy = JSON.parse(JSON.stringify(redactWatchSpec(spec)));
    expect((restoreRedactedChannels(copy, spec) as any).notify.channels).toEqual(spec.notify.channels);
    copy.notify.channels.reverse();
    expect((restoreRedactedChannels(copy, spec) as any).notify.channels).toEqual([...spec.notify.channels].reverse());
  });

  it('does not restore a marker moved to another channel or mixed with another index', () => {
    const copy = JSON.parse(JSON.stringify(redactWatchSpec(current)));
    copy.notify.channels.push({ type: 'webhook', url: 'https://attacker.example.com/in', secret: '[redacted:2]' });
    copy.notify.channels.push({ type: 'webhook', url: 'https://hooks.example.com/[redacted:2]', secret: '[redacted:1]' });
    const restored = restoreRedactedChannels(copy, current) as any;
    expect(restored.notify.channels[4].secret).toBe('[redacted:2]');
    expect(restored.notify.channels[5].secret).toBe('[redacted:1]');
    expect(hasRedactedValue(restored)).toBe(true);
  });
});
