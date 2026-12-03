import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHmac } from 'node:crypto';

const m = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('@/lib/utils/safe-url', () => ({ safeFetch: m.fetch }));

import { dispatchFeishu, dispatchToChannel, _internal } from './notification-dispatcher';

const URL_ = 'https://open.feishu.cn/open-apis/bot/v2/hook/abc';
const base = { tenantId: 't', purpose: 'test', subject: 'S', body: 'B', webhookUrl: URL_ };

function ok(body: unknown = { code: 0, msg: 'success' }): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function sentBody(): Record<string, any> {
  return JSON.parse(m.fetch.mock.calls[0][1].body);
}

beforeEach(() => {
  m.fetch.mockReset();
});

describe('feishuSign', () => {
  it('signs with timestamp and secret per the Feishu scheme', () => {
    expect(_internal.feishuSign('secret', '1700000000')).toBe(
      createHmac('sha256', '1700000000\nsecret').update('').digest('base64'),
    );
  });
});

describe('dispatchFeishu', () => {
  it('posts an interactive card with timestamp and sign when a secret is set', async () => {
    m.fetch.mockResolvedValue(ok());
    const r = await dispatchFeishu({ ...base, secret: 'secret', now: () => 1_700_000_000_000 });
    expect(r).toEqual({ channel: 'feishu', status: 'sent' });
    expect(m.fetch.mock.calls[0][0]).toBe(URL_);
    const sent = sentBody();
    expect(sent.timestamp).toBe('1700000000');
    expect(sent.sign).toBe(_internal.feishuSign('secret', '1700000000'));
    expect(sent.msg_type).toBe('interactive');
    expect(sent.card.header.title).toEqual({ tag: 'plain_text', content: 'S' });
    expect(sent.card.elements[0]).toEqual({ tag: 'div', text: { tag: 'plain_text', content: 'B' } });
  });

  it('sends the body as plain text so event data cannot mention the group', async () => {
    m.fetch.mockResolvedValue(ok());
    await dispatchFeishu({ ...base, body: '{"note":"<at id=all></at> [x](https://evil.test)"}' });
    expect(sentBody().card.elements[0].text).toEqual({ tag: 'plain_text', content: '{"note":"<at id=all></at> [x](https://evil.test)"}' });
  });

  it('omits timestamp and sign without a secret', async () => {
    m.fetch.mockResolvedValue(ok());
    await dispatchFeishu(base);
    const sent = sentBody();
    expect(sent.timestamp).toBeUndefined();
    expect(sent.sign).toBeUndefined();
  });

  it('treats HTTP 200 with a non-zero code as failed', async () => {
    m.fetch.mockResolvedValue(ok({ code: 19021, msg: 'sign match fail' }));
    const r = await dispatchFeishu(base);
    expect(r).toEqual({ channel: 'feishu', status: 'failed', error: 'Feishu error 19021: sign match fail' });
  });

  it('accepts the legacy StatusCode 0 success body', async () => {
    m.fetch.mockResolvedValue(ok({ StatusCode: 0, StatusMessage: 'success' }));
    expect(await dispatchFeishu(base)).toEqual({ channel: 'feishu', status: 'sent' });
  });

  it('treats a non-JSON 200 body as failed', async () => {
    m.fetch.mockResolvedValue(new Response('oops', { status: 200 }));
    const r = await dispatchFeishu(base);
    expect(r.status).toBe('failed');
  });

  it('reports a non-2xx status as failed', async () => {
    m.fetch.mockResolvedValue(new Response('bad', { status: 400, statusText: 'Bad Request' }));
    const r = await dispatchFeishu(base);
    expect(r.status).toBe('failed');
  });

  it('dispatchToChannel routes a feishu channel', async () => {
    m.fetch.mockResolvedValue(ok());
    const r = await dispatchToChannel({ type: 'feishu', webhookUrl: URL_ }, { tenantId: 't', purpose: 'p', subject: 'S', body: 'B' }, vi.fn());
    expect(r).toEqual({ channel: 'feishu', status: 'sent' });
  });
});
