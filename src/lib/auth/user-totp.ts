import { encryptCredentials, decryptCredentials } from '@/lib/services/credentials-crypto';
import { verifyTotp } from './totp';
import { recordAudit } from '@/lib/audit/record';

export type TotpErrorCode =
  | 'ALREADY_ENROLLED'
  | 'NOT_ENROLLED'
  | 'INVALID_CODE'
  | 'INVALID_CURRENT_CODE'
  | 'ENROLLED_AFTER_LOCK';

export class TotpError extends Error {
  constructor(readonly code: TotpErrorCode, message: string) {
    super(message);
    this.name = 'TotpError';
  }
}

interface TotpRow {
  userId: string;
  secretEnc: string;
  enrolledAt: Date;
}

export interface UserTotpDb {
  userTotp: {
    findUnique(args: { where: { userId: string } }): Promise<TotpRow | null>;
    create(args: { data: { userId: string; secretEnc: string; enrolledAt: Date } }): Promise<TotpRow>;
    update(args: { where: { userId: string }; data: { secretEnc: string } }): Promise<TotpRow>;
  };
}

function secretOf(row: TotpRow): string {
  return decryptCredentials<{ secret?: string }>(row.secretEnc).secret ?? '';
}

export async function getTotpStatus(db: UserTotpDb, userId: string): Promise<{ enrolled: boolean; enrolledAt: Date | null }> {
  const row = await db.userTotp.findUnique({ where: { userId } });
  return { enrolled: !!row, enrolledAt: row?.enrolledAt ?? null };
}

export async function enrollTotp(db: UserTotpDb, userId: string, secret: string, code: string): Promise<void> {
  if (await db.userTotp.findUnique({ where: { userId } })) {
    throw new TotpError('ALREADY_ENROLLED', 'An authenticator is already set up. Use Replace with a code from it.');
  }
  if (!verifyTotp(secret, code)) throw new TotpError('INVALID_CODE', 'Invalid code.');
  await db.userTotp.create({ data: { userId, secretEnc: encryptCredentials({ secret }), enrolledAt: new Date() } });
  recordAudit({ action: 'user.totp_bound', entityType: 'user', entityId: userId, summary: 'Set up an authenticator app' });
}

export async function replaceTotp(
  db: UserTotpDb,
  userId: string,
  currentCode: string,
  secret: string,
  code: string,
): Promise<void> {
  const row = await db.userTotp.findUnique({ where: { userId } });
  if (!row) throw new TotpError('NOT_ENROLLED', 'Set up your authenticator app first.');
  if (!verifyTotp(secretOf(row), currentCode)) {
    throw new TotpError('INVALID_CURRENT_CODE', 'The code from your current authenticator is invalid.');
  }
  if (!verifyTotp(secret, code)) throw new TotpError('INVALID_CODE', 'Invalid code.');
  await db.userTotp.update({ where: { userId }, data: { secretEnc: encryptCredentials({ secret }) } });
  recordAudit({ action: 'user.totp_bound', entityType: 'user', entityId: userId, summary: 'Replaced the authenticator app' });
}

export async function verifyUserTotp(db: UserTotpDb, userId: string, code: string): Promise<{ ok: boolean; enrolledAt: Date | null }> {
  const row = await db.userTotp.findUnique({ where: { userId } });
  if (!row) return { ok: false, enrolledAt: null };
  return { ok: verifyTotp(secretOf(row), code), enrolledAt: row.enrolledAt };
}
