import { defineRoute } from '@/lib/api/define-route';
import { getBasePrisma } from '@/lib/db';
import { requireSessionUser } from '@/lib/auth/require-session-user';
import { generateTotpSecret, otpauthUrl } from '@/lib/auth/totp';

export const POST = defineRoute('POST /api/account/totp/secret', {}, async ({ request }) => {
  const userId = requireSessionUser(request);
  const user = await getBasePrisma().user.findUnique({ where: { id: userId }, select: { email: true } });
  const secret = generateTotpSecret();
  return { secret, otpauthUrl: otpauthUrl(secret, user?.email ?? userId, new URL(request.url).host) };
});
