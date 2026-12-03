import { describe, it, expect } from 'vitest';
import { BingConversionApiAdapter } from './conversion-api.adapter';
import { ConversionEvent } from '../../../domain/value-objects/conversion-event';
import { Money } from '../../../../shared-kernel/money';

const event = ConversionEvent.create({
  eventName: 'purchase',
  eventId: 'Purchase:s1:sale1',
  eventTimeMs: 1_700_000_000_000,
  value: Money.of(2999, 'USD'),
  sourceUrl: 'https://shop.test/',
});
const dest = { id: 'd1', kind: 'PIXEL' as const, externalId: '187000123', isDefault: true };

function capture() {
  const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
  const fetchImpl = async (url: string, init: any) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return new Response('{}', { status: 200, headers: { 'x-request-id': 'REQ1' } });
  };
  return { calls, adapter: new BingConversionApiAdapter(fetchImpl as any) };
}

describe('BingConversionApiAdapter', () => {
  it('posts a custom event to the UET tag endpoint with bearer auth', async () => {
    const { calls, adapter } = capture();
    const res = await adapter.sendConversion({
      accessToken: 'capi-tok',
      destination: dest,
      event,
      payload: { clickIds: [{ field: 'msclkid', value: 'DD4AFCCC-B1C9-4A4C-AD95-44DD7E5006AB' }], hashedEmail: 'a'.repeat(64) },
    });
    expect(res).toEqual({ acknowledged: true, providerRef: 'REQ1' });
    expect(calls[0].url).toBe('https://capi.uet.microsoft.com/v1/187000123/events');
    expect(calls[0].headers.authorization).toBe('Bearer capi-tok');
    const e = calls[0].body.data[0];
    expect(e).toMatchObject({
      eventType: 'custom',
      eventId: 'Purchase:s1:sale1',
      eventName: 'purchase',
      eventTime: 1_700_000_000,
      eventSourceUrl: 'https://shop.test/',
      customData: { value: 29.99, currency: 'USD' },
    });
    expect(e.userData).toEqual({ msclkid: 'dd4afcccb1c94a4cad9544dd7e5006ab', em: 'a'.repeat(64) });
  });

  it('falls back to anonymousId when no identifier is available', async () => {
    const { calls, adapter } = capture();
    await adapter.sendConversion({ accessToken: 't', destination: dest, event, payload: { clickIds: [] } });
    expect(calls[0].body.data[0].userData).toEqual({ anonymousId: 'Purchase:s1:sale1' });
  });

  it('marks 5xx/429 retryable and 400/401 permanent, with the error code', async () => {
    const r503 = await new BingConversionApiAdapter((async () => new Response('x', { status: 503 })) as any)
      .sendConversion({ accessToken: 't', destination: dest, event, payload: { clickIds: [] } });
    expect(r503).toMatchObject({ acknowledged: false, retryable: true });
    const body = JSON.stringify({ error: { code: 'Unauthorized', message: 'nope' } });
    const r401 = await new BingConversionApiAdapter((async () => new Response(body, { status: 401 })) as any)
      .sendConversion({ accessToken: 't', destination: dest, event, payload: { clickIds: [] } });
    expect(r401.acknowledged).toBe(false);
    expect(r401.retryable).toBe(false);
    expect(r401.error).toBe('BING CAPI 401: Unauthorized nope');
  });
});
