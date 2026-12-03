import { getBasePrisma } from '@/lib/db';
import { recordAudit } from '@/lib/audit/record';
import { runWithTenant } from '@/lib/tenant/context';

const ADMIN_ROLE_NAME = 'Admin';

interface Owner { id: string; label: string }

// The earliest active member holding the built-in Admin role.
export async function findFirstAdmin(tenantId: string): Promise<Owner | null> {
  const db = getBasePrisma();
  const role = await db.role.findFirst({ where: { tenantId, isSystem: true, name: ADMIN_ROLE_NAME }, select: { id: true } });
  if (!role) return null;
  const members = await db.membership.findMany({
    where: { tenantId, status: 'active', roleIds: { has: role.id } },
    orderBy: { createdAt: 'asc' },
    select: { userId: true },
  });
  for (const { userId } of members) {
    const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, email: true, name: true, status: true } });
    if (user && user.status === 'active') return { id: user.id, label: user.name?.trim() || user.email };
  }
  return null;
}

async function findMemberByEmail(tenantId: string, email: string): Promise<Owner | null> {
  const db = getBasePrisma();
  const user = await db.user.findUnique({ where: { email: email.trim().toLowerCase() }, select: { id: true, email: true, name: true, status: true } });
  if (!user || user.status !== 'active') return null;
  const membership = await db.membership.findFirst({ where: { tenantId, userId: user.id, status: 'active' }, select: { id: true } });
  return membership ? { id: user.id, label: user.name?.trim() || user.email } : null;
}

// Keys issued before keys were bound to people have no owner and are rejected until they get one.
// Their stored scope is kept as a ceiling, so assigning them never widens what they could do.
export async function assignOwnerlessApiKeys(tenantId: string, ownerId: string): Promise<number> {
  const result = await getBasePrisma().apiKey.updateMany({ where: { tenantId, userId: null }, data: { userId: ownerId } });
  return result.count;
}

function recordOwnerAssigned(tenantId: string, owner: Owner, count: number): void {
  runWithTenant(tenantId, () =>
    recordAudit({
      action: 'api_key.owner_assigned',
      entityType: 'api_key',
      summary: `Assigned ${count} API key(s) without an owner to ${owner.label}`,
      changes: [{ field: 'ownerUserId', before: null, after: owner.id }],
    }),
  );
}

function readFlag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

export async function runApiKeysAssignOwner(args: string[]): Promise<void> {
  try {
    const email = readFlag(args, '--email');
    const tenants = await getBasePrisma().apiKey.findMany({ where: { userId: null }, distinct: ['tenantId'], select: { tenantId: true } });
    if (tenants.length === 0) {
      process.stdout.write('No API keys without an owner.\n');
      return;
    }
    let failed = false;
    for (const { tenantId } of tenants) {
      const owner = email ? await findMemberByEmail(tenantId, email) : await findFirstAdmin(tenantId);
      if (!owner) {
        failed = true;
        process.stderr.write(`tenant ${tenantId}: no ${email ? `active member ${email}` : 'active Admin'} found, keys left without an owner\n`);
        continue;
      }
      const count = await assignOwnerlessApiKeys(tenantId, owner.id);
      if (count > 0) recordOwnerAssigned(tenantId, owner, count);
      process.stdout.write(`tenant ${tenantId}: ${count} API key(s) assigned to ${owner.label}\n`);
    }
    if (failed) process.exit(1);
  } catch (err) {
    process.stderr.write(`Error: ${(err as Error).message}\n`);
    process.exit(1);
  }
}
