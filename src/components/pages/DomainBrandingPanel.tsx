import React from 'react';
import { Card as DsCard } from '@/components/primitives/ds';
import { AlertBox, Switch } from '@/components/primitives';
import type { DomainDto } from '@/contracts/site-config';
import { useDomainIdentity, type FieldSpec } from './domain-identity-form';

const BRAND_FIELDS: FieldSpec[] = [
  { key: 'storeName', label: 'Store name', placeholder: 'Uses the domain name when empty' },
  { key: 'logoUrl', label: 'Logo URL', placeholder: 'https://cdn.example.com/logo.png' },
  { key: 'faviconUrl', label: 'Favicon URL', placeholder: 'https://cdn.example.com/favicon.png' },
  { key: 'timeZone', label: 'Time zone', placeholder: 'e.g. Europe/Berlin; uses the site time zone when empty' },
];

export default function DomainBrandingPanel({ domain, siteNoindex = false }: { domain: DomainDto; siteNoindex?: boolean }) {
  const { identity, setIdentity, error, renderField, saveRow } = useDomainIdentity(domain);
  const noindexInherited = identity.noindex === null;

  return (
    <div className="flex flex-col gap-5 max-w-[720px]">
      <DsCard>
        <div className="text-[13.5px] font-semibold text-ds-ink">Branding</div>
        <div className="text-[12.5px] text-ds-muted mt-1 mb-4">
          Storefront pages on this domain, and order and recall emails for sales on it, use these values. Logo and favicon are never borrowed from another domain.
        </div>
        {error && <AlertBox type="error">{error}</AlertBox>}
        <div className="flex flex-col gap-3">{BRAND_FIELDS.map(renderField)}</div>
        <div className="flex items-start gap-2 mt-4">
          <Switch
            id="domain-noindex"
            checked={noindexInherited ? siteNoindex : identity.noindex === true}
            onCheckedChange={(noindex: boolean) => setIdentity((prev) => ({ ...prev, noindex }))}
            className={noindexInherited ? 'opacity-40' : undefined}
            aria-label="Discourage search engines on this domain"
          />
          <label htmlFor="domain-noindex" className="text-[13px] text-ds-ink cursor-pointer">
            Discourage search engines on this domain
            <span className="block text-[12px] text-ds-muted">
              {noindexInherited
                ? `Follows the site-wide switch on the Domains list (currently ${siteNoindex ? 'on' : 'off'}). Toggle to set this domain's own value.`
                : 'This domain uses its own value and ignores the site-wide switch on the Domains list.'}
            </span>
          </label>
          {!noindexInherited && (
            <button
              type="button"
              className="ml-auto shrink-0 text-[12.5px] text-ds-muted hover:text-ds-ink hover:underline"
              onClick={() => setIdentity((prev) => ({ ...prev, noindex: null }))}
            >
              Use site-wide setting
            </button>
          )}
        </div>
        {saveRow}
      </DsCard>
    </div>
  );
}
