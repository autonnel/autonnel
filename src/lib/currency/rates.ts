import { getCurrentTenantId } from '@/lib/tenant/context';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { getCurrencySettings, type CurrencySettings } from './settings';
import { fetchEcbDaily, fetchEcbRange, type EcbDaily } from './fetch-ecb';

export const BACKFILL_DAYS = 400;
const CHUNK = 2000;

export interface RateInfo {
  rate: number;
  date: string | null;
}

const day = (s: string) => new Date(`${s}T00:00:00.000Z`);
const validDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(day(s).getTime()) && iso(day(s)) === s;
const iso = (d: Date) => d.toISOString().slice(0, 10);

async function eurRate(date: string, quote: string): Promise<RateInfo | null> {
  if (quote === 'EUR') return { rate: 1, date: null };
  const row = await getTenantPrisma().exchangeRate.findFirst({
    where: { base: 'EUR', quote, date: { lte: day(date) } },
    orderBy: { date: 'desc' },
    select: { rate: true, date: true },
  });
  return row ? { rate: row.rate, date: iso(row.date) } : null;
}

function manualRate(s: CurrencySettings, from: string, to: string): number | null {
  const toReporting = (cur: string) => (cur === s.reportingCurrency ? 1 : s.manualRates[cur]);
  const a = toReporting(from);
  const b = toReporting(to);
  return a > 0 && b > 0 ? a / b : null;
}

export async function rateInfo(date: string, from: string, to: string): Promise<RateInfo | null> {
  if (!validDate(date)) return null;
  if (from === to) return { rate: 1, date: null };
  const settings = await getCurrencySettings();
  if (settings.mode === 'manual') {
    const rate = manualRate(settings, from, to);
    return rate === null ? null : { rate, date: null };
  }
  const [a, b] = await Promise.all([eurRate(date, from), eurRate(date, to)]);
  if (!a || !b) return null;
  const dates = [a.date, b.date].filter((d): d is string => d !== null).sort();
  return { rate: b.rate / a.rate, date: dates[0] ?? null };
}

export async function rateOn(date: string, from: string, to: string): Promise<number | null> {
  return (await rateInfo(date, from, to))?.rate ?? null;
}

function roundHalfAwayFromZero(n: number): number {
  return n < 0 ? -Math.round(-n) : Math.round(n);
}

export async function convertMinor(amountMinor: number, from: string, to: string, date: string): Promise<number | null> {
  const rate = await rateOn(date, from, to);
  return rate === null ? null : roundHalfAwayFromZero(amountMinor * rate);
}

export async function currenciesInUse(): Promise<string[]> {
  const db = getTenantPrisma();
  const [orders, connections] = await Promise.all([
    db.order.findMany({ distinct: ['currencyCode'], select: { currencyCode: true } }),
    db.adAccountConnection.findMany({ distinct: ['reportingCurrency'], select: { reportingCurrency: true } }),
  ]);
  const codes = new Set<string>();
  for (const o of orders as Array<{ currencyCode: string | null }>) if (o.currencyCode) codes.add(o.currencyCode);
  for (const c of connections as Array<{ reportingCurrency: string | null }>) if (c.reportingCurrency) codes.add(c.reportingCurrency);
  return [...codes].sort();
}

function toRows(days: EcbDaily[]) {
  const tenantId = getCurrentTenantId();
  return days.flatMap(({ date, base, rates }) =>
    Object.entries(rates)
      .filter(([, rate]) => Number.isFinite(rate) && rate > 0)
      .map(([quote, rate]) => ({ tenantId, date: day(date), base, quote, rate, source: 'ecb' })),
  );
}

async function store(days: EcbDaily[]): Promise<number> {
  const rows = toRows(days);
  let written = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const res = await getTenantPrisma().exchangeRate.createMany({ data: rows.slice(i, i + CHUNK), skipDuplicates: true });
    written += res.count;
  }
  return written;
}

export async function refreshAutoRates(
  fetcher: () => Promise<EcbDaily> = fetchEcbDaily,
  rangeFetcher: (from: string, to: string) => Promise<EcbDaily[]> = fetchEcbRange,
): Promise<{ written: number }> {
  const latest = await fetcher();
  const days: EcbDaily[] = [];
  if ((await getTenantPrisma().exchangeRate.count({ where: { base: 'EUR' } })) === 0) {
    const to = new Date();
    const from = new Date(to.getTime() - BACKFILL_DAYS * 86_400_000);
    days.push(...(await rangeFetcher(iso(from), iso(to))));
  }
  days.push(latest);
  return { written: await store(days) };
}
