import React, { useEffect, useState } from 'react';
import type { CustomField } from '@puckeditor/core';

const STORE_DEFAULT_LABEL = 'Store default';

// Regions already list exactly the currencies the commerce backend sells in.
// null while the regions are still loading.
export function currencyOptions(regionCurrencies: string[] | null, current = ''): { label: string; value: string }[] {
  const codes = [...new Set((regionCurrencies ?? []).map((c) => c.toUpperCase()))];
  const options = [{ label: STORE_DEFAULT_LABEL, value: '' }, ...codes.map((c) => ({ label: c, value: c }))];
  if (current && !codes.includes(current.toUpperCase())) {
    const label = regionCurrencies ? `${current} (not enabled in the commerce backend)` : current;
    options.push({ label, value: current });
  }
  return options;
}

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

  const options = currencyOptions(regionCurrencies, value);

  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      style={{ width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid #D1D5DB', background: 'white' }}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </select>
  );
}

export function createPageCurrencyField(): CustomField<string | undefined> {
  return {
    type: 'custom',
    label: 'Page Currency',
    render: ({ value, onChange }) => <PageCurrencySelect value={value || ''} onChange={onChange} />,
  };
}
