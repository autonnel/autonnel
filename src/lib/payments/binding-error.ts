import { ApiCallError } from '@/lib/api/client';

export function bindingErrorMessage(err: unknown, fields: Array<{ key: string; label: string }>): string {
  if (!(err instanceof ApiCallError)) return err instanceof Error ? err.message : 'Save failed';
  if (err.status !== 422) return err.message;
  switch (err.message) {
    case 'MISSING_FIELD': {
      const field = fields.find((f) => f.key === err.body.field);
      return `${field?.label ?? String(err.body.field ?? 'A field')} is required`;
    }
    case 'ACCOUNT_INACTIVE':
      return 'This account is inactive. Activate it on the Payment page first.';
    case 'ACCOUNT_NOT_FOUND':
      return 'This account no longer exists.';
    case 'PROVIDER_MISMATCH':
      return 'This account belongs to another provider.';
    default:
      return err.message;
  }
}
