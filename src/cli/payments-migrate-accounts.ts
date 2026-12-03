import { getBasePrisma } from '@/lib/db';
import { runWithTenant } from '@/lib/tenant/context';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { getPaymentConfigDoc, PAYMENT_KV_KEY } from '@/lib/config/payment';
import { createPaymentAccountRaw } from '@/lib/payments/accounts';

export type PaymentsMigrateResult = { accountsCreated: number; intentsBackfilled: number };

async function migrateTenant(): Promise<PaymentsMigrateResult> {
  const prisma = getTenantPrisma();
  const doc = await getPaymentConfigDoc();
  const entries = Object.values(doc.providers).filter((e) => !!e);
  const names = new Set((await prisma.paymentAccount.findMany({ select: { name: true } })).map((a) => a.name));
  let accountsCreated = 0;
  let intentsBackfilled = 0;
  for (const entry of entries) {
    if (await prisma.paymentAccount.findFirst({ where: { id: entry.id }, select: { id: true } })) continue;
    const name = names.has(entry.name.trim()) ? `${entry.name.trim()} (${entry.provider})` : entry.name.trim();
    await createPaymentAccountRaw({
      id: entry.id,
      provider: entry.provider,
      name,
      credentials: entry.credentials,
      settings: (entry.settings ?? {}) as Record<string, unknown>,
      isActive: entry.isActive,
    });
    names.add(name);
    accountsCreated++;
  }
  for (const entry of entries) {
    const res = await prisma.paymentIntent.updateMany({
      where: { provider: entry.provider, accountId: null },
      data: { accountId: entry.id },
    });
    intentsBackfilled += res.count;
  }
  return { accountsCreated, intentsBackfilled };
}

export async function runPaymentsMigrateAccounts(opts: { tenantId?: string } = {}): Promise<PaymentsMigrateResult> {
  const tenantIds = opts.tenantId
    ? [opts.tenantId]
    : (await getBasePrisma().configEntry.findMany({ where: { configKey: PAYMENT_KV_KEY }, select: { tenantId: true } })).map((r) => r.tenantId);
  const total = { accountsCreated: 0, intentsBackfilled: 0 };
  for (const tenantId of tenantIds) {
    const r = await runWithTenant(tenantId, migrateTenant);
    total.accountsCreated += r.accountsCreated;
    total.intentsBackfilled += r.intentsBackfilled;
    process.stdout.write(`tenant ${tenantId}: payment accounts created ${r.accountsCreated}, payments linked ${r.intentsBackfilled}\n`);
  }
  if (tenantIds.length === 0) process.stdout.write('No tenants with a payment config found.\n');
  return total;
}

export async function runPaymentsMigrateAccountsCli(_args: string[]): Promise<void> {
  try {
    await runPaymentsMigrateAccounts();
  } catch (err) {
    process.stderr.write(`Error: ${(err as Error).message}\n`);
    process.exit(1);
  }
}
