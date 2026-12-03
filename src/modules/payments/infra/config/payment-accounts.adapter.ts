import { resolveDomainAccounts, resolveIntentAccount, type ResolvedAccount } from '../../../../lib/payments/resolve-account';
import type { PaymentAccountsPort } from '../../application/ports/outbound';
import type { PaymentIntent } from '../../domain/payment-intent';

export class PaymentAccountsAdapter implements PaymentAccountsPort {
  forDomain(domainId: string): Promise<ResolvedAccount[]> {
    return resolveDomainAccounts(domainId);
  }
  forIntent(intent: PaymentIntent): Promise<ResolvedAccount> {
    return resolveIntentAccount(intent);
  }
}
