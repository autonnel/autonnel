import { describe, it, expect } from 'vitest';
import { MetaConversionApiAdapter } from './conversion-api.adapter';
import { ConversionEvent } from '../../../domain/value-objects/conversion-event';
import { Money } from '../../../../shared-kernel/money';

const event = ConversionEvent.create({ eventName: 'Purchase', eventId: 'evt1', eventTimeMs: 1_700_000_000_000, value: Money.of(2999, 'USD') });
const dest = { id: 'd1', kind: 'PIXEL' as const, externalId: '123456', isDefault: true };

describe('MetaConversionApiAdapter', () => {
  it('POSTs the events payload to the pixel endpoint and returns providerRef on 200', async () => {
    let captured: any;
    const fetchImpl = async (url: string, init: any) => {
      captured = { url, body: JSON.parse(init.body) };
      return new Response(JSON.stringify({ events_received: 1, fbtrace_id: 'TRACE9' }), { status: 200 });
    };
    const adapter = new MetaConversionApiAdapter(fetchImpl as any);
    const res = await adapter.sendConversion({
      accessToken: 'tok', destination: dest, event,
      payload: { clickIds: [{ field: 'fbc', value: 'fb.1.1.x' }], hashedEmail: 'a'.repeat(64) },
    });
    expect(res.acknowledged).toBe(true);
    expect(res.providerRef).toBe('TRACE9');
    expect(res.eventsReceived).toBe(1);
    expect(captured.url).toContain('/123456/events');
    expect(captured.body.data[0].event_name).toBe('Purchase');
    expect(captured.body.data[0].event_id).toBe('evt1');
    expect(captured.body.data[0].user_data.em).toContain('a'.repeat(64));
  });

  it('keeps the trace and retries a 200 reporting zero events received', async () => {
    const adapter = new MetaConversionApiAdapter(async () => Response.json({ events_received: 0, fbtrace_id: 'T0' }));
    const result = await adapter.sendConversion({ accessToken: 't', destination: dest, event, payload: { clickIds: [] } });
    expect(result).toEqual({
      acknowledged: false, retryable: true, error: 'META CAPI 200: events_received=0 [fbtrace T0]',
    });
  });

  it.each(['{}', 'invalid json', '{"events_received":"1"}', '{"events_received":2}'])(
    'requires a valid receipt for the one event sent (%s)', async (body) => {
      const adapter = new MetaConversionApiAdapter(async () => new Response(body));
      const result = await adapter.sendConversion({ accessToken: 't', destination: dest, event, payload: { clickIds: [] } });
      expect(result).toMatchObject({ acknowledged: false, retryable: true });
    },
  );

  it('sends the storefront URL as event_source_url so Meta can tell brands apart', async () => {
    let body: any;
    const adapter = new MetaConversionApiAdapter((async (_u: string, init: any) => { body = JSON.parse(init.body); return Response.json({ events_received: 1 }); }) as any);
    const withSource = ConversionEvent.create({ eventName: 'Purchase', eventId: 'e2', eventTimeMs: 1, sourceUrl: 'https://shop-b.test/' });
    await adapter.sendConversion({ accessToken: 't', destination: dest, event: withSource, payload: { clickIds: [] } });
    expect(body.data[0].event_source_url).toBe('https://shop-b.test/');
    await adapter.sendConversion({ accessToken: 't', destination: dest, event, payload: { clickIds: [] } });
    expect(body.data[0]).not.toHaveProperty('event_source_url');
  });

  it('marks 5xx as retryable and 400 as permanent', async () => {
    const adapter5 = new MetaConversionApiAdapter((async () => new Response('err', { status: 503 })) as any);
    expect((await adapter5.sendConversion({ accessToken: 't', destination: dest, event, payload: { clickIds: [] } })).retryable).toBe(true);
    const adapter4 = new MetaConversionApiAdapter((async () => new Response('bad', { status: 400 })) as any);
    const r4 = await adapter4.sendConversion({ accessToken: 't', destination: dest, event, payload: { clickIds: [] } });
    expect(r4.acknowledged).toBe(false);
    expect(r4.retryable).toBe(false);
  });
  it('includes the Graph API error code and message in the failure', async () => {
    const body = { error: { message: 'Invalid parameter', code: 100, error_subcode: 2804003, error_user_msg: 'Event time too old', fbtrace_id: 'T1' } };
    const adapter = new MetaConversionApiAdapter((async () => new Response(JSON.stringify(body), { status: 400 })) as any);
    const r = await adapter.sendConversion({ accessToken: 't', destination: dest, event, payload: { clickIds: [] } });
    expect(r.error).toBe('META CAPI 400: code 100/2804003 Invalid parameter (Event time too old) [fbtrace T1]');
  });

  it('falls back to the status code when the error body is not JSON', async () => {
    const adapter = new MetaConversionApiAdapter((async () => new Response('bad', { status: 400 })) as any);
    const r = await adapter.sendConversion({ accessToken: 't', destination: dest, event, payload: { clickIds: [] } });
    expect(r.error).toBe('META CAPI 400');
  });
});
