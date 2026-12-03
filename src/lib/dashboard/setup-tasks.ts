import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { getConfig } from '@/lib/config/get-config';
import { getS3Config } from '@/lib/config/storage';
import { listPaymentAccounts } from '@/lib/payments/accounts';
import { listEmailSenders } from '@/lib/email/domain-transport';
import { listLlmModels } from '@/lib/config/llm-models';
import { paymentSetupStatus } from './overview-helpers';

export interface SetupTask {
  id: 'domain' | 'ecommerce' | 'storage' | 'payment' | 'funnel' | 'email' | 'llm';
  label: string;
  description: string;
  href: string;
  optional: boolean;
  completed: boolean;
}

function safe<T>(p: Promise<T>, fallback: T): Promise<T> {
  return p.catch(() => fallback);
}

export async function loadSetupTasks(): Promise<SetupTask[]> {
  const db = getTenantPrisma();
  const [domains, ecommerce, storage, payments, funnelCount, email, llmModels] = await Promise.all([
    safe(db.domain.findMany({ select: { id: true } }) as Promise<Array<{ id: string }>>, []),
    safe(getConfig<{ provider?: string }>('ecommerce.config'), null),
    safe(getS3Config(), null),
    safe(listPaymentAccounts(), []),
    safe(db.funnel.count() as Promise<number>, 0),
    safe(listEmailSenders(), []),
    safe(listLlmModels(), []),
  ]);
  const payment = paymentSetupStatus({ accounts: payments, domainIds: domains.map((d) => d.id) });
  const unboundCount = payment.unboundDomainIds.length;

  return [
    {
      id: 'domain',
      label: 'Bind a domain',
      description: 'Pages are served only on domains they are attached to; each domain is a brand',
      href: '/pages?tab=domains',
      optional: false,
      completed: domains.length > 0,
    },
    {
      id: 'ecommerce',
      label: 'Connect headless eCommerce',
      description: 'Link Shopify, WooCommerce or Picocart to pull products and push orders',
      href: '/settings/ecommerce',
      optional: false,
      completed: !!ecommerce,
    },
    {
      id: 'storage',
      label: 'Configure storage',
      description: 'S3-compatible storage for page assets and media uploads',
      href: '/settings/storage',
      optional: false,
      completed: !!storage,
    },
    {
      id: 'payment',
      label: 'Bind a payment account',
      description:
        payment.configured && unboundCount > 0
          ? `${unboundCount} ${unboundCount === 1 ? 'domain has' : 'domains have'} no payment account and cannot take payments`
          : 'Add a PayPal or Stripe account, then bind it to each domain that takes payments',
      href: payment.configured || payments.length === 0 ? '/payment' : '/pages?tab=domains',
      optional: false,
      completed: payment.configured,
    },
    {
      id: 'funnel',
      label: 'Create your first funnel',
      description: 'Landing pages, checkout and upsells in one flow',
      href: '/funnels?new=1',
      optional: false,
      completed: funnelCount > 0,
    },
    {
      id: 'email',
      label: 'Set up email',
      description: 'Transactional emails: receipts, shipping updates and recall',
      href: '/pages?tab=domains',
      optional: true,
      completed: email.length > 0,
    },
    {
      id: 'llm',
      label: 'Configure LLM',
      description: 'Enables AI page generation and conversion analysis',
      href: '/settings/llm',
      optional: true,
      completed: llmModels.length > 0,
    },
  ];
}
