export type PayPalEnvironment = 'live' | 'sandbox';

const HOSTS: Record<PayPalEnvironment, string> = {
  live: 'https://api-m.paypal.com',
  sandbox: 'https://api-m.sandbox.paypal.com',
};

export class PayPalCredentialsError extends Error {
  constructor(
    message: string,
    readonly reason: 'invalid' | 'unreachable',
  ) {
    super(message);
    this.name = 'PayPalCredentialsError';
  }
}

type Probe = { env: PayPalEnvironment; ok: boolean; status?: number; error?: string };

async function probe(env: PayPalEnvironment, basic: string, fetchFn: typeof fetch): Promise<Probe> {
  try {
    const res = await fetchFn(`${HOSTS[env]}/v1/oauth2/token`, {
      method: 'POST',
      headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string };
    return { env, ok: res.ok && !!json.access_token, status: res.status, error: json.error };
  } catch (err) {
    return { env, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// Client IDs carry no environment marker, so the only reliable signal is which OAuth host accepts the pair.
export async function detectPayPalEnvironment(
  clientId: string,
  clientSecret: string,
  fetchFn: typeof fetch = (input, init) => fetch(input, init),
): Promise<PayPalEnvironment> {
  const basic = btoa(`${clientId}:${clientSecret}`);
  const results = await Promise.all([probe('live', basic, fetchFn), probe('sandbox', basic, fetchFn)]);
  const accepted = results.find((r) => r.ok);
  if (accepted) return accepted.env;
  if (results.some((r) => r.status === undefined || r.status >= 500)) {
    throw new PayPalCredentialsError('Could not reach PayPal to verify the credentials. Try again.', 'unreachable');
  }
  throw new PayPalCredentialsError(
    'PayPal rejected this Client ID and Secret in both live and sandbox. Check that both come from the same REST app.',
    'invalid',
  );
}
