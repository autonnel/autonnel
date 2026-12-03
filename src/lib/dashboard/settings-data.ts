import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { getBasePrisma, dbAll } from '@/lib/db';
import { readEnv } from '@/lib/runtime/env';
import {
  describeRuntime,
  describeDbProvider,
  maskDbUrl,
  type SystemInfo,
  type LogRow,
} from './settings-helpers';

function safe<T>(p: Promise<T>, fallback: T): Promise<T> {
  return p.catch(() => fallback);
}

export async function loadSystemInfo(): Promise<SystemInfo> {
  const db = getTenantPrisma();
  const base = getBasePrisma();

  const [pageCount, funnelCount, userCount, orderCount, dbCheck] = await dbAll([
    () => safe(db.page.count(), 0),
    () => safe(db.funnel.count(), 0),
    () => safe(base.user.count(), 0),
    () => safe(db.order.count(), 0),
    (): Promise<boolean> => safe(base.$queryRawUnsafe<unknown[]>('SELECT 1').then(() => true), false),
  ]);

  const isCf = typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';
  const { runtime, runtimeLabel } = describeRuntime(isCf);
  const dbUrl = readEnv('DATABASE_URL') || null;

  return {
    version: readEnv('npm_package_version') || '0.1.0',
    runtime,
    runtimeLabel,
    dbProvider: describeDbProvider(dbUrl) + (dbUrl ? ` · ${maskDbUrl(dbUrl)}` : ''),
    dbConnected: dbCheck,
    totalPages: pageCount,
    totalFunnels: funnelCount,
    totalUsers: userCount,
    totalOrders: orderCount,
  };
}

export async function loadRecentRequestLogs(_limit = 50): Promise<LogRow[]> {
  return [];
}

