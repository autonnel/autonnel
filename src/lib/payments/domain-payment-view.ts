import type { DomainPaymentDto, DomainPaymentProviderDto } from '@/contracts/site-config';
import { getAllProviders } from '@/lib/adapters/payment/registry';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { getPaymentAccountCredentials, listDomainBindings, listPaymentAccounts } from './accounts';
import '@/lib/adapters/payment/providers';

export async function domainExists(domainId: string): Promise<boolean> {
  if (!domainId) return false;
  return Boolean(await getTenantPrisma().domain.findFirst({ where: { id: domainId }, select: { id: true } }));
}

// Binding fields are non-secret by contract, so an account's legacy value for one may be shown as a prefill.
async function prefillFor(accountId: string, keys: string[]): Promise<Record<string, string>> {
  if (keys.length === 0) return {};
  const credentials = (await getPaymentAccountCredentials(accountId)) ?? {};
  const out: Record<string, string> = {};
  for (const key of keys) if (credentials[key]) out[key] = credentials[key];
  return out;
}

export async function getDomainPaymentView(domainId: string): Promise<DomainPaymentDto | null> {
  if (!(await domainExists(domainId))) return null;
  const [bindings, accounts] = await Promise.all([listDomainBindings(domainId), listPaymentAccounts()]);

  const providers = await Promise.all(
    getAllProviders().map(async (reg): Promise<DomainPaymentProviderDto> => {
      const fields = reg.bindingFields ?? [];
      const keys = fields.map((f) => f.key);
      const bound = bindings.find((b) => b.provider === reg.dbProvider) ?? null;
      const selectable = accounts.filter((a) => a.provider === reg.dbProvider && (a.isActive || a.id === bound?.accountId));
      return {
        provider: reg.dbProvider,
        displayName: reg.displayName,
        bindingFields: fields.map((f) => ({
          key: f.key,
          label: f.label,
          ...(f.placeholder ? { placeholder: f.placeholder } : {}),
          ...(f.hint ? { hint: f.hint } : {}),
        })),
        binding: bound
          ? { accountId: bound.accountId, accountName: bound.accountName, accountActive: bound.accountActive, settings: bound.settings }
          : null,
        accounts: await Promise.all(
          selectable.map(async (a) => ({ id: a.id, name: a.name, isActive: a.isActive, prefill: await prefillFor(a.id, keys) })),
        ),
      };
    }),
  );
  return { domainId, providers };
}
