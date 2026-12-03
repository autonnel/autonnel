import { safeFetch } from '@/lib/utils/safe-url';

export interface EcbDaily {
  date: string;
  base: 'EUR';
  rates: Record<string, number>;
}

const API = 'https://api.frankfurter.dev/v1';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

async function getJson(path: string): Promise<Record<string, unknown>> {
  const res = await safeFetch(`${API}${path}`, { timeoutMs: 20_000, maxBytes: 8 * 1024 * 1024 });
  if (!res.ok) throw new Error(`ECB rates request failed: ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

export async function fetchEcbDaily(): Promise<EcbDaily> {
  const body = await getJson('/latest?base=EUR');
  const rates = body.rates as Record<string, number> | undefined;
  if (body.base !== 'EUR' || !DATE_RE.test(String(body.date)) || !rates || Object.keys(rates).length === 0) {
    throw new Error('Unexpected ECB rates payload');
  }
  return { date: body.date as string, base: 'EUR', rates };
}

export async function fetchEcbRange(from: string, to: string): Promise<EcbDaily[]> {
  const body = await getJson(`/${from}..${to}?base=EUR`);
  const byDate = body.rates as Record<string, Record<string, number>> | undefined;
  if (body.base !== 'EUR' || !byDate || Object.keys(byDate).length === 0) {
    throw new Error('Unexpected ECB rates payload');
  }
  return Object.entries(byDate)
    .filter(([date]) => DATE_RE.test(date))
    .map(([date, rates]) => ({ date, base: 'EUR' as const, rates }));
}
