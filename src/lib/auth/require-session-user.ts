import { ApiError } from '@/lib/api/define-route';
import { getPrincipal } from '@/modules/identity/application/principal-resolution';
import { TotpError } from './user-totp';

export function requireSessionUser(request: Request): string {
  if (request.headers.has('authorization')) throw new ApiError(403, 'Only a signed-in person can do this.');
  const principal = getPrincipal();
  if (principal?.kind !== 'user') throw new ApiError(403, 'Only a signed-in person can do this.');
  return principal.userId;
}

export function totpErrorToApi(err: unknown): never {
  if (err instanceof TotpError) throw new ApiError(400, err.message, { code: err.code });
  throw err;
}
