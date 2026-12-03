import { describe, expect, it } from 'vitest';
import { detectPayPalEnvironment, PayPalCredentialsError } from './paypal-environment';

type Reply = { status: number; body?: unknown } | Error;

function fakeFetch(replies: { live: Reply; sandbox: Reply }) {
  const calls: { url: string; auth: string | null }[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, auth: new Headers(init?.headers).get('authorization') });
    const reply = url.startsWith('https://api-m.sandbox.paypal.com') ? replies.sandbox : replies.live;
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status });
  }) as typeof fetch;
  return { fn, calls };
}

const token = { status: 200, body: { access_token: 'tok' } };
const rejected = { status: 401, body: { error: 'invalid_client' } };

describe('detectPayPalEnvironment', () => {
  it('returns the environment whose OAuth host accepts the credentials', async () => {
    const sandbox = fakeFetch({ live: rejected, sandbox: token });
    expect(await detectPayPalEnvironment('cid', 'sec', sandbox.fn)).toBe('sandbox');
    expect(sandbox.calls.map((c) => c.url).sort()).toEqual([
      'https://api-m.paypal.com/v1/oauth2/token',
      'https://api-m.sandbox.paypal.com/v1/oauth2/token',
    ]);
    expect(sandbox.calls[0].auth).toBe(`Basic ${btoa('cid:sec')}`);

    expect(await detectPayPalEnvironment('cid', 'sec', fakeFetch({ live: token, sandbox: rejected }).fn)).toBe('live');
  });

  it('rejects credentials neither environment accepts as invalid', async () => {
    const err = await detectPayPalEnvironment('cid', 'bad', fakeFetch({ live: rejected, sandbox: rejected }).fn).catch((e) => e);
    expect(err).toBeInstanceOf(PayPalCredentialsError);
    expect(err.reason).toBe('invalid');
  });

  it('reports a network failure or PayPal 5xx as unreachable instead of invalid', async () => {
    const down = await detectPayPalEnvironment('cid', 's', fakeFetch({ live: new Error('ECONNRESET'), sandbox: rejected }).fn).catch((e) => e);
    expect(down.reason).toBe('unreachable');
    const outage = await detectPayPalEnvironment('cid', 's', fakeFetch({ live: rejected, sandbox: { status: 503 } }).fn).catch((e) => e);
    expect(outage.reason).toBe('unreachable');
  });

  it('treats a 200 without an access token as not accepted', async () => {
    const err = await detectPayPalEnvironment('cid', 's', fakeFetch({ live: { status: 200, body: {} }, sandbox: rejected }).fn).catch((e) => e);
    expect(err.reason).toBe('invalid');
  });
});
