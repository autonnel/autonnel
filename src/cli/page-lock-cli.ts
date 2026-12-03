import { getBasePrisma } from '@/lib/db';
import { recordAudit } from '@/lib/audit/record';
import { runWithTenant } from '@/lib/tenant/context';

interface ResetDb {
  user: { findUnique(args: { where: { email: string }; select: { id: true } }): Promise<{ id: string } | null> };
  userTotp: { deleteMany(args: { where: { userId: string } }): Promise<{ count: number }> };
  membership: { findMany(args: { where: { userId: string }; select: { tenantId: true } }): Promise<Array<{ tenantId: string }>> };
}

interface UnlockDb {
  page: {
    findMany(args: {
      where: { id?: string; lockedAt: { not: null } };
      select: { id: true; tenantId: true; name: true };
    }): Promise<Array<{ id: string; tenantId: string; name: string }>>;
    updateMany(args: {
      where: { id: { in: string[] }; lockedAt: { not: null } };
      data: { lockedAt: null; lockedById: null };
    }): Promise<{ count: number }>;
  };
}

type UnlockTarget = { pageId: string } | { all: true };

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

export function parseResetArgs(args: string[]): { email: string } | null {
  const email = flag(args, '--email');
  return email ? { email } : null;
}

export function parseUnlockArgs(args: string[]): UnlockTarget | null {
  const pageId = flag(args, '--page');
  const all = args.includes('--all');
  if (all === !!pageId) return null;
  return pageId ? { pageId } : { all: true };
}

export async function resetTotp(db: ResetDb, email: string): Promise<string> {
  const user = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (!user) return `No user with email ${email}`;
  const { count } = await db.userTotp.deleteMany({ where: { userId: user.id } });
  if (count === 0) return `No authenticator for ${email}`;
  const memberships = await db.membership.findMany({ where: { userId: user.id }, select: { tenantId: true } });
  for (const { tenantId } of memberships) {
    runWithTenant(tenantId, () =>
      recordAudit({ action: 'user.totp_reset', entityType: 'user', entityId: user.id, entityLabel: email, summary: `Removed the authenticator of ${email}` }),
    );
  }
  return `Removed authenticator for ${email}`;
}

export async function unlockPages(db: UnlockDb, target: UnlockTarget): Promise<string> {
  const where = 'pageId' in target ? { id: target.pageId, lockedAt: { not: null } as const } : { lockedAt: { not: null } as const };
  const pages = await db.page.findMany({ where, select: { id: true, tenantId: true, name: true } });
  if (pages.length === 0) return 'Unlocked 0 page(s)';
  const { count } = await db.page.updateMany({
    where: { id: { in: pages.map((p) => p.id) }, lockedAt: { not: null } },
    data: { lockedAt: null, lockedById: null },
  });
  for (const page of pages) {
    runWithTenant(page.tenantId, () =>
      recordAudit({
        action: 'page.unlocked',
        entityType: 'page',
        entityId: page.id,
        entityLabel: page.name,
        summary: `Unlocked page ${page.name} from the command line`,
        context: { pageIds: [page.id] },
      }),
    );
  }
  return `Unlocked ${count} page(s)`;
}

async function run(task: () => Promise<string>): Promise<void> {
  try {
    process.stdout.write(`${await task()}\n`);
  } catch (err) {
    process.stderr.write(`Error: ${(err as Error).message}\n`);
    process.exit(1);
  }
}

export async function runTotpReset(args: string[]): Promise<void> {
  const parsed = parseResetArgs(args);
  if (!parsed) {
    process.stderr.write('Usage: npx autonnel totp:reset --email <email>\n');
    process.exit(1);
  }
  await run(() => resetTotp(getBasePrisma() as never, parsed.email));
}

export async function runPagesUnlock(args: string[]): Promise<void> {
  const parsed = parseUnlockArgs(args);
  if (!parsed) {
    process.stderr.write('Usage: npx autonnel pages:unlock --page <id> | --all\n');
    process.exit(1);
  }
  await run(() => unlockPages(getBasePrisma() as never, parsed));
}
