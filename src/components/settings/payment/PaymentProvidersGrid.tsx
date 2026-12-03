import React from 'react';
import { Badge as DsBadge } from '../../primitives/ds';
import { getProviderLogo } from './logos';

export interface AccountRowData {
  id: string;
  name: string;
  mode?: string;
  isActive: boolean;
  boundDomains: { id: string; host: string }[];
}

export interface ProviderGroupData {
  id: string;
  displayName: string;
  accounts: AccountRowData[];
}

interface Props {
  providers: ProviderGroupData[];
  canEdit: boolean;
}

export function domainPaymentHref(domainId: string): string {
  return `/pages/domains/${encodeURIComponent(domainId)}?tab=payment`;
}

export default function PaymentProvidersGrid({ providers, canEdit }: Props) {
  if (providers.length === 0) {
    return <div className="text-[13px] text-ds-muted py-8 text-center">No payment providers registered.</div>;
  }

  return (
    <div className="flex flex-col gap-5">
      {providers.map((p) => (
        <ProviderSection key={p.id} provider={p} canEdit={canEdit} />
      ))}
    </div>
  );
}

function ProviderSection({ provider, canEdit }: { provider: ProviderGroupData; canEdit: boolean }) {
  const slug = provider.id.toLowerCase();
  return (
    <section
      id={slug}
      aria-label={`${provider.displayName} accounts`}
      className="rounded-[10px] border border-ds-line bg-ds-card shadow-[0_1px_2px_rgba(17,24,39,.04)] scroll-mt-20"
    >
      <header className="flex items-center justify-between gap-3 px-5 py-4 border-b border-ds-line">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex-shrink-0">{getProviderLogo(provider.id)}</div>
          <span className="text-[13px] font-medium text-ds-ink truncate">{provider.displayName}</span>
        </div>
        {canEdit && (
          <a
            href={`/payment/accounts/new?provider=${encodeURIComponent(slug)}`}
            className="inline-flex items-center h-7 px-2.5 text-[12px] rounded-md bg-ds-card border border-ds-line text-ds-ink hover:bg-[#F9FAFB] no-underline whitespace-nowrap"
          >
            Add account
          </a>
        )}
      </header>
      {provider.accounts.length === 0 ? (
        <div className="px-5 py-4 text-[12.5px] text-ds-muted">No accounts yet.</div>
      ) : (
        <ul className="divide-y divide-ds-line">
          {provider.accounts.map((a) => (
            <AccountRow key={a.id} account={a} />
          ))}
        </ul>
      )}
    </section>
  );
}

function AccountRow({ account }: { account: AccountRowData }) {
  const count = account.boundDomains.length;
  return (
    <li className="px-5 py-3 flex flex-wrap items-center gap-x-4 gap-y-2">
      <a
        href={`/payment/accounts/${encodeURIComponent(account.id)}`}
        className="text-[13px] font-medium text-ds-accent hover:underline min-w-0 truncate"
      >
        {account.name}
      </a>
      <div className="flex items-center gap-2">
        {account.mode && <DsBadge tone={account.mode === 'live' ? 'ok' : 'muted'}>{account.mode.toUpperCase()}</DsBadge>}
        <DsBadge tone={account.isActive ? 'ok' : 'muted'}>{account.isActive ? 'Active' : 'Inactive'}</DsBadge>
      </div>
      <div className="ml-auto text-[12.5px] text-ds-muted flex flex-wrap items-center gap-x-1.5">
        {count === 0 ? (
          <span>Not bound to any domain</span>
        ) : (
          <>
            <span>
              Bound to {count} {count === 1 ? 'domain' : 'domains'}:
            </span>
            {account.boundDomains.map((d, i) => (
              <span key={d.id}>
                <a href={domainPaymentHref(d.id)} className="text-ds-accent hover:underline">
                  {d.host}
                </a>
                {i < count - 1 ? ',' : ''}
              </span>
            ))}
          </>
        )}
      </div>
    </li>
  );
}
