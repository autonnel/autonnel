import { describe, it, expect } from 'vitest';
import { diffFields } from './record';
import { configChanges } from '@/lib/config/config-audit';

const leaks = (value: unknown, secrets: string[]) => secrets.filter((s) => JSON.stringify(value).includes(s));

describe('URL credentials in audit changes', () => {
  it('notifications routes: Slack webhook, Feishu and generic webhook channels', () => {
    const routes = [
      { id: 'r1', name: 'Ops Slack', enabled: true, events: ['order.paid'], channel: { type: 'slack', webhookUrl: 'https://hooks.slack.com/services/T0/B0/SLACKTOKEN' } },
      { id: 'r2', name: 'Feishu', enabled: true, events: ['order.paid'], channel: { type: 'webhook', url: 'https://open.feishu.cn/open-apis/bot/v2/hook/FEISHUTOKEN', secret: 'SIGNSECRET' } },
      { id: 'r3', name: 'Generic', enabled: true, events: ['order.paid'], channel: { type: 'webhook', url: 'https://ops.example.com/notify?token=QUERYTOKEN' } },
    ];
    const changes = configChanges('notifications.routes', null, routes);
    expect(leaks(changes, ['SLACKTOKEN', 'FEISHUTOKEN', 'SIGNSECRET', 'QUERYTOKEN'])).toEqual([]);
    expect(changes).toContainEqual({ field: 'notifications.routes.r1.channel.webhookUrl', before: '[redacted]', after: '[redacted]' });
    expect(changes).toContainEqual({ field: 'notifications.routes.r3.channel.url', before: null, after: 'https://ops.example.com/notify?[redacted]' });
    expect(changes).toContainEqual({ field: 'notifications.routes.r1.name', before: null, after: 'Ops Slack' });
  });

  it('a hook URL and a callback URL by field name, userinfo anywhere', () => {
    const changes = diffFields({}, {
      hookUrl: 'https://x.example.com/abc',
      'settings.notifyUrl': 'https://shop.com/api/notify?sig=CALLBACKSIG',
      'settings.proxyUrl': 'http://proxyuser:PROXYPASS@149.52.79.211:8080',
      'settings.apiBaseUrl': 'https://api.example.com/v1',
    });
    expect(leaks(changes, ['abc', 'CALLBACKSIG', 'proxyuser', 'PROXYPASS'])).toEqual([]);
    expect(changes).toContainEqual({ field: 'hookUrl', before: '[redacted]', after: '[redacted]' });
    expect(changes).toContainEqual({ field: 'settings.proxyUrl', before: null, after: 'http://[redacted]@149.52.79.211:8080/' });
    expect(changes).toContainEqual({ field: 'settings.apiBaseUrl', before: null, after: 'https://api.example.com/v1' });
  });

  it('WooCommerce consumer key and secret', () => {
    const changes = configChanges('ecommerce.config', null, { provider: 'WOOCOMMERCE', options: { consumerKey: 'ck_123', consumerSecret: 'cs_456' } });
    expect(leaks(changes, ['ck_123', 'cs_456'])).toEqual([]);
  });
});
