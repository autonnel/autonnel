import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { decryptCredentials, encryptCredentials } from '@/lib/services/credentials-crypto';
import { getBindingFields } from '@/lib/adapters/payment/registry';
import '@/lib/adapters/payment/providers';
import { diffFields, recordAudit, REDACTED } from '@/lib/audit/record';
import { prefixFields, recordDomainAudit } from '@/lib/audit/snapshot';

export type PaymentAccountPublic = {
  id: string;
  provider: string;
  name: string;
  settings: Record<string, unknown>;
  isActive: boolean;
  boundDomains: { id: string; host: string }[];
  createdAt: Date;
  updatedAt: Date;
};

export type DomainPaymentBinding = {
  provider: string;
  accountId: string;
  accountName: string;
  accountActive: boolean;
  settings: Record<string, string>;
};

export class PaymentAccountInUseError extends Error {
  constructor(public readonly reason: 'bound' | 'referenced') {
    super(reason === 'bound' ? 'Payment account is bound to a domain' : 'Payment account is referenced by payments');
    this.name = 'PaymentAccountInUseError';
  }
}

export class PaymentAccountNameTakenError extends Error {
  constructor() {
    super('A payment account with this name already exists');
    this.name = 'PaymentAccountNameTakenError';
  }
}

function rethrowNameTaken(err: unknown): never {
  if ((err as { code?: string })?.code === 'P2002') throw new PaymentAccountNameTakenError();
  throw err;
}

export type PaymentBindingErrorCode = 'ACCOUNT_NOT_FOUND' | 'PROVIDER_MISMATCH' | 'ACCOUNT_INACTIVE' | 'MISSING_FIELD' | 'UNKNOWN_FIELD' | 'DOMAIN_NOT_FOUND';

export class PaymentBindingError extends Error {
  constructor(public readonly code: PaymentBindingErrorCode, public readonly field?: string) {
    super(field ? `${code}: ${field}` : code);
    this.name = 'PaymentBindingError';
  }
}

export type RequiredBindingFields = (provider: string) => readonly string[];

export const requiredBindingFields: RequiredBindingFields = (provider) => getBindingFields(provider).map((f) => f.key);

const accountInclude = { bindings: { include: { domain: { select: { id: true, host: true } } } } } as const;

type AccountRow = {
  id: string;
  provider: string;
  name: string;
  credentials: string;
  settings: unknown;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  bindings?: { domain?: { id: string; host: string } | null }[];
};

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export function toStringMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(asObject(v))) if (typeof val === 'string') out[k] = val;
  return out;
}

function toPublic(row: AccountRow): PaymentAccountPublic {
  return {
    id: row.id,
    provider: row.provider,
    name: row.name,
    settings: asObject(row.settings),
    isActive: row.isActive,
    boundDomains: (row.bindings ?? []).flatMap((b) => (b.domain ? [{ id: b.domain.id, host: b.domain.host }] : [])),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function readCredentials(encrypted: string): Record<string, string> {
  return toStringMap(decryptCredentials<Record<string, string>>(encrypted));
}

function isUnchanged(value: string | undefined): boolean {
  return value === undefined || value.trim() === '' || value === '****';
}

export async function listPaymentAccounts(provider?: string): Promise<PaymentAccountPublic[]> {
  const rows = await getTenantPrisma().paymentAccount.findMany({
    where: provider ? { provider } : {},
    include: accountInclude,
    orderBy: { createdAt: 'asc' },
  });
  return (rows as AccountRow[]).map(toPublic);
}

export async function getPaymentAccount(id: string): Promise<PaymentAccountPublic | null> {
  const row = await getTenantPrisma().paymentAccount.findFirst({ where: { id }, include: accountInclude });
  return row ? toPublic(row as AccountRow) : null;
}

export async function getPaymentAccountCredentials(id: string): Promise<Record<string, string> | null> {
  const row = await getTenantPrisma().paymentAccount.findFirst({ where: { id } });
  return row ? readCredentials(row.credentials) : null;
}

export async function createPaymentAccountRaw(input: {
  provider: string;
  name: string;
  credentials: string;
  settings?: Record<string, unknown>;
  isActive?: boolean;
  id?: string;
}): Promise<PaymentAccountPublic> {
  const row = await getTenantPrisma().paymentAccount.create({
    data: {
      ...(input.id ? { id: input.id } : {}),
      provider: input.provider,
      name: input.name.trim(),
      credentials: input.credentials,
      settings: (input.settings ?? {}) as object,
      isActive: input.isActive ?? true,
    } as never, // tenantId is injected by the tenant extension
    include: accountInclude,
  }).catch(rethrowNameTaken);
  const created = toPublic(row as AccountRow);
  recordAudit({
    ...accountEntity(created),
    action: 'payment_account.created',
    summary: `Created ${created.provider} payment account ${created.name}`,
    changes: [
      ...diffFields({}, { provider: created.provider, name: created.name, isActive: created.isActive, ...prefixFields('settings', created.settings) }),
      { field: 'credentials', before: null, after: REDACTED },
    ],
  });
  return created;
}

export async function createPaymentAccount(input: {
  provider: string;
  name: string;
  credentials: Record<string, string>;
  settings?: Record<string, unknown>;
  isActive?: boolean;
  id?: string;
}): Promise<PaymentAccountPublic> {
  return createPaymentAccountRaw({ ...input, credentials: encryptCredentials(input.credentials) });
}

export async function updatePaymentAccount(
  id: string,
  patch: { name?: string; credentials?: Record<string, string>; settings?: Record<string, unknown>; isActive?: boolean },
): Promise<PaymentAccountPublic> {
  const prisma = getTenantPrisma();
  const current = await prisma.paymentAccount.findFirst({ where: { id } });
  if (!current) throw new PaymentBindingError('ACCOUNT_NOT_FOUND');

  const data: Record<string, unknown> = {};
  if (patch.name !== undefined) data.name = patch.name.trim();
  if (patch.settings !== undefined) data.settings = patch.settings;
  if (patch.isActive !== undefined) data.isActive = patch.isActive;
  const changedCredentials: string[] = [];
  if (patch.credentials) {
    const merged = readCredentials(current.credentials);
    for (const [k, v] of Object.entries(patch.credentials)) {
      if (isUnchanged(v) || merged[k] === v) continue;
      merged[k] = v;
      changedCredentials.push(k);
    }
    data.credentials = encryptCredentials(merged);
  }

  const row = await prisma.paymentAccount
    .update({ where: { id: current.id }, data, include: accountInclude })
    .catch(rethrowNameTaken);
  const updated = toPublic(row as AccountRow);
  const changes = [
    ...diffFields(
      { name: current.name, isActive: current.isActive, ...prefixFields('settings', current.settings) },
      { name: updated.name, isActive: updated.isActive, ...prefixFields('settings', updated.settings) },
    ),
    ...changedCredentials.map((k) => ({ field: `credentials.${k}`, before: REDACTED, after: REDACTED })),
  ];
  if (changes.length > 0) {
    recordAudit({ ...accountEntity(updated), action: 'payment_account.updated', summary: `Changed payment account ${updated.name}`, changes });
  }
  return updated;
}

export async function replacePaymentAccountField(provider: string, id: string, field: string, expected: string, value: string) {
  const accounts = getTenantPrisma().paymentAccount;
  const where = { id, provider, isActive: true };
  const row = await accounts.findFirst({ where });
  if (!row) return 'not_found' as const;
  const credentials = readCredentials(row.credentials);
  // A failed decryption also yields an empty object. Never overwrite it.
  if (!Object.keys(credentials).length) throw new Error('Cannot read payment account credentials');
  const current = credentials[field] ?? '';
  if (current === value) return 'unchanged' as const;
  if (current !== expected) return 'conflict' as const;
  const result = await accounts.updateMany({
    where: { ...where, credentials: row.credentials },
    data: { credentials: encryptCredentials({ ...credentials, [field]: value }) },
  });
  if (!result.count) return 'conflict' as const;
  recordAudit({
    ...accountEntity(toPublic(row)),
    action: 'payment_account.updated',
    summary: `Changed payment account ${row.name}`,
    changes: [{ field: `credentials.${field}`, before: REDACTED, after: REDACTED }],
  });
  return 'updated' as const;
}

export async function deletePaymentAccount(id: string): Promise<void> {
  const prisma = getTenantPrisma();
  if ((await prisma.domainPaymentAccount.count({ where: { accountId: id } })) > 0) throw new PaymentAccountInUseError('bound');
  if ((await prisma.paymentIntent.count({ where: { accountId: id } })) > 0) throw new PaymentAccountInUseError('referenced');
  const current = await prisma.paymentAccount.findFirst({ where: { id } });
  if (!current) return;
  await prisma.paymentAccount.delete({ where: { id: current.id } });
  recordAudit({
    action: 'payment_account.deleted',
    entityType: 'payment_account',
    entityId: current.id,
    entityLabel: current.name,
    summary: `Deleted ${current.provider} payment account ${current.name}`,
  });
}

export async function listDomainBindings(domainId: string): Promise<DomainPaymentBinding[]> {
  const rows = await getTenantPrisma().domainPaymentAccount.findMany({
    where: { domainId },
    include: { account: true },
    orderBy: { provider: 'asc' },
  });
  return rows.map((b) => ({
    provider: b.provider,
    accountId: b.accountId,
    accountName: b.account.name,
    accountActive: b.account.isActive,
    settings: toStringMap(b.settings),
  }));
}

export async function setDomainBinding(
  domainId: string,
  provider: string,
  value: { accountId: string; settings?: Record<string, string> } | null,
  requiredFields: RequiredBindingFields = requiredBindingFields,
): Promise<void> {
  const prisma = getTenantPrisma();
  const previous = await readBinding(prisma, domainId, provider);
  const bindingFields = (b: { account?: { name: string } | null; settings?: unknown } | null) =>
    b ? { [`payment.${provider}.account`]: b.account?.name ?? null, ...prefixFields(`payment.${provider}`, b.settings) } : {};
  if (value === null) {
    const removed = await prisma.domainPaymentAccount.deleteMany({ where: { domainId, provider } });
    if ((removed?.count ?? 0) > 0) {
      await recordBindingAudit({
        action: 'payment_account.unbound',
        domainId,
        summary: (host) => `Removed the ${provider} payment account from ${host}`,
        changes: diffFields(bindingFields(previous), {}),
      });
    }
    return;
  }

  const account = await prisma.paymentAccount.findFirst({ where: { id: value.accountId } });
  if (!account) throw new PaymentBindingError('ACCOUNT_NOT_FOUND');
  if (account.provider !== provider) throw new PaymentBindingError('PROVIDER_MISMATCH');
  if (!account.isActive) throw new PaymentBindingError('ACCOUNT_INACTIVE');

  const declared = requiredFields(provider);
  const settings: Record<string, string> = {};
  for (const [k, v] of Object.entries(value.settings ?? {})) {
    if (!declared.includes(k)) throw new PaymentBindingError('UNKNOWN_FIELD', k);
    if (typeof v === 'string') settings[k] = v.trim();
  }
  for (const field of declared) {
    if (!settings[field]) throw new PaymentBindingError('MISSING_FIELD', field);
  }

  // The upsert where is not tenant-scoped, so the domain must be proven to belong to this tenant.
  if (!(await prisma.domain.findFirst({ where: { id: domainId }, select: { id: true } }))) {
    throw new PaymentBindingError('DOMAIN_NOT_FOUND');
  }

  await prisma.domainPaymentAccount.upsert({
    where: { domainId_provider: { domainId, provider } },
    create: { domainId, provider, accountId: account.id, settings } as never,
    update: { accountId: account.id, settings },
  });
  const changes = diffFields(bindingFields(previous), bindingFields({ account, settings }));
  if (changes.length > 0) {
    await recordBindingAudit({
      action: 'payment_account.bound',
      domainId,
      summary: (host) => `Bound ${provider} payment account ${account.name} to ${host}`,
      changes,
    });
  }
}

// recordDomainAudit reads the domain and its pages; the binding change must not depend on it.
async function recordBindingAudit(input: Parameters<typeof recordDomainAudit>[0]): Promise<void> {
  try {
    await recordDomainAudit(input);
  } catch {
    // Recording never fails the binding change.
  }
}

// Only for the audit entry, so a failed read never blocks the binding change.
async function readBinding(prisma: ReturnType<typeof getTenantPrisma>, domainId: string, provider: string) {
  try {
    return await prisma.domainPaymentAccount.findFirst({ where: { domainId, provider }, include: { account: true } });
  } catch {
    return null;
  }
}

const accountEntity = (a: PaymentAccountPublic) => ({ entityType: 'payment_account', entityId: a.id, entityLabel: a.name });
