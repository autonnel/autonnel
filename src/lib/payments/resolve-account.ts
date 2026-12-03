import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { decryptCredentials } from '@/lib/services/credentials-crypto';
import { getAllDbProviderKeys, getBindingFields } from '@/lib/adapters/payment/registry';
import { getPaymentConfigDoc } from '@/lib/config/payment';
import '@/lib/adapters/payment/providers';

export type ResolvedAccount = {
  accountId: string;
  provider: string;
  config: Record<string, string>;
  bindingSettings: Record<string, string>;
};

export type IntentAccountRef = {
  provider: string;
  accountId: string | null;
  bindingSettings: Record<string, string> | null;
};

export class LegacyIntentAccountError extends Error {
  constructor() {
    super('payment intent has no account; run npx autonnel payments:migrate-accounts');
    this.name = 'LegacyIntentAccountError';
  }
}

export class PaymentAccountMissingError extends Error {
  constructor(public readonly accountId: string) {
    super(`payment account ${accountId} not found`);
    this.name = 'PaymentAccountMissingError';
  }
}

export class PaymentAccountProviderMismatchError extends Error {
  constructor(public readonly accountId: string, public readonly expected: string, public readonly actual: string) {
    super(`payment account ${accountId} belongs to ${actual}, not ${expected}`);
    this.name = 'PaymentAccountProviderMismatchError';
  }
}

type AccountRow = { id: string; provider: string; credentials: string; settings: unknown; isActive: boolean };

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function toStringMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(asObject(v))) if (typeof val === 'string') out[k] = val;
  return out;
}

// Only declared binding fields may override the account, so a stored row cannot redirect credentials.
function declaredBindingSettings(provider: string, raw: unknown): Record<string, string> {
  const stored = toStringMap(raw);
  const out: Record<string, string> = {};
  for (const { key } of getBindingFields(provider)) if (key in stored) out[key] = stored[key];
  return out;
}

// Settings keep their raw values (toggles are booleans); providers read them through the config map.
function resolve(account: AccountRow, rawBindingSettings: unknown): ResolvedAccount {
  const bindingSettings = declaredBindingSettings(account.provider, rawBindingSettings);
  const credentials = toStringMap(decryptCredentials<Record<string, string>>(account.credentials));
  return {
    accountId: account.id,
    provider: account.provider,
    config: { ...(asObject(account.settings) as Record<string, string>), ...credentials, ...bindingSettings },
    bindingSettings,
  };
}

function registrationRank(provider: string, order: string[]): number {
  const i = order.indexOf(provider);
  return i === -1 ? Number.MAX_SAFE_INTEGER : i;
}

export async function resolveDomainAccounts(domainId: string): Promise<ResolvedAccount[]> {
  const bindings = await getTenantPrisma().domainPaymentAccount.findMany({ where: { domainId }, include: { account: true } });
  const order = getAllDbProviderKeys();
  return bindings
    .filter((b) => b.account?.isActive)
    .sort((a, b) => registrationRank(a.provider, order) - registrationRank(b.provider, order) || a.provider.localeCompare(b.provider))
    .map((b) => resolve(b.account as AccountRow, b.settings));
}

export async function resolveDomainAccount(domainId: string, provider: string): Promise<ResolvedAccount | null> {
  return (await resolveDomainAccounts(domainId)).find((a) => a.provider === provider) ?? null;
}

// Every operation after creation uses the intent's account and binding snapshot, even when the
// account is inactive or no longer bound.
export async function resolveIntentAccount(intent: IntentAccountRef): Promise<ResolvedAccount> {
  const accountId = await intentAccountId(intent);
  if (!accountId) throw new LegacyIntentAccountError();
  const account = await getTenantPrisma().paymentAccount.findFirst({ where: { id: accountId } });
  if (!account) {
    if (!intent.accountId) throw new LegacyIntentAccountError();
    throw new PaymentAccountMissingError(accountId);
  }
  if (account.provider !== intent.provider) throw new PaymentAccountProviderMismatchError(account.id, intent.provider, account.provider);
  return resolve(account as AccountRow, intent.bindingSettings);
}

export async function intentAccountId(intent: Pick<IntentAccountRef, 'provider' | 'accountId'>): Promise<string | null> {
  return intent.accountId ?? (await legacyAccountId(intent.provider));
}

// Intents created before the account migration resolve to the account migrated from their old
// payment.config entry (same id) until the backfill sets accountId.
async function legacyAccountId(provider: string): Promise<string | null> {
  return (await getPaymentConfigDoc()).providers[provider]?.id ?? null;
}
