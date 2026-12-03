import { defineRoute, ApiError } from '@/lib/api/define-route';
import { getBasePrisma } from '@/lib/db';
import { requireSessionUser, totpErrorToApi } from '@/lib/auth/require-session-user';
import { enrollTotp, getTotpStatus, replaceTotp, type UserTotpDb } from '@/lib/auth/user-totp';

const totpDb = () => getBasePrisma() as unknown as UserTotpDb;

export const GET = defineRoute('GET /api/account/totp', {}, async ({ request }) => {
  const userId = requireSessionUser(request);
  const status = await getTotpStatus(totpDb(), userId);
  return { enrolled: status.enrolled, enrolledAt: status.enrolledAt?.toISOString() ?? null };
});

export const POST = defineRoute('POST /api/account/totp', {}, async ({ input, request }) => {
  const userId = requireSessionUser(request);
  const secret = typeof input?.secret === 'string' ? input.secret : '';
  const code = typeof input?.code === 'string' ? input.code : '';
  if (!secret || !code) throw new ApiError(400, 'Secret and code are required.');
  try {
    if (typeof input?.currentCode === 'string') await replaceTotp(totpDb(), userId, input.currentCode, secret, code);
    else await enrollTotp(totpDb(), userId, secret, code);
    return { ok: true } as const;
  } catch (err) {
    return totpErrorToApi(err);
  }
});
