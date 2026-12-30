import type { AccountDomainDto } from '@/contracts/site-config';
import { getProviderByDbKey } from '@/lib/adapters/payment/registry';
import '@/lib/adapters/payment/providers';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { toStringMap } from './accounts';

export async function listAccountDomains(provider: string): Promise<AccountDomainDto[]> {
  const rows = await getTenantPrisma().domain.findMany({
    select: {
      id: true,
      host: true,
      paymentBindings: {
        select: { provider: true, accountId: true, settings: true, account: { select: { name: true, isActive: true } } },
      },
    },
    orderBy: { host: 'asc' },
  });
  return rows.map((d) => {
    const own = d.paymentBindings.find((b) => b.provider === provider);
    return {
      id: d.id,
      host: d.host,
      binding: own ? { accountId: own.accountId, accountName: own.account.name, settings: toStringMap(own.settings) } : null,
      hasOtherActivePayment: d.paymentBindings.some(
        (b) => b.provider !== provider && b.account.isActive && Boolean(getProviderByDbKey(b.provider)),
      ),
    };
  });
}
