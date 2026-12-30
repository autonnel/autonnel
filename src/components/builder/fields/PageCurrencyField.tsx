import React, { useEffect, useState } from 'react';
import { AutoField, FieldLabel, type Config, type CustomField } from '@puckeditor/core';
import { ChevronDown } from 'lucide-react';
import { currencyOptions } from './page-currency-options';

const FIELD_LABEL = 'Page Currency';

function PageCurrencySelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [regionCurrencies, setRegionCurrencies] = useState<string[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/shop/regions')
      .then((res) => (res.ok ? res.json() : null) as Promise<{ regions?: { currencyCode?: string }[] } | null>)
      .then((data) => {
        if (cancelled || !data) return;
        setRegionCurrencies((data.regions ?? []).map((r) => r.currencyCode).filter((c): c is string => !!c));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <FieldLabel label={FIELD_LABEL} icon={<ChevronDown size={16} />}>
      <AutoField
        field={{ type: 'select', options: currencyOptions(regionCurrencies, value) }}
        value={value}
        onChange={onChange}
      />
    </FieldLabel>
  );
}

const pageCurrencyField: CustomField<string | undefined> = {
  type: 'custom',
  label: FIELD_LABEL,
  render: ({ value, onChange }) => <PageCurrencySelect value={value || ''} onChange={onChange} />,
};

// Imports the Puck runtime, so only the editor shell may use this module, never config.tsx.
export function withPageCurrencyField(config: Config): Config {
  return {
    ...config,
    root: { ...config.root, fields: { ...config.root?.fields, currency: pageCurrencyField } },
  } as Config;
}
