import * as React from 'react';
import type { PageMetricsSite } from '@/composition/analytics/page-metrics';
import type { FunnelMetrics } from '@/lib/analytics/funnel-metrics';
import MetricsTable, { type MetricsTableRow } from './MetricsTable';

export interface PageMetricsPanelProps {
  sites: PageMetricsSite[];
  total: FunnelMetrics;
  currency: string;
  currencyIssue: boolean;
}

export default function PageMetricsPanel({ sites, total, currency, currencyIssue }: PageMetricsPanelProps) {
  const [open, setOpen] = React.useState<ReadonlySet<string>>(new Set());
  const toggle = (host: string) => {
    const next = new Set(open);
    if (next.has(host)) next.delete(host);
    else next.add(host);
    setOpen(next);
  };
  const rows: MetricsTableRow[] = [];
  for (const site of sites) {
    const expanded = open.has(site.host);
    rows.push({
      key: site.host,
      depth: 0,
      label: `${site.host} (${site.funnels.length})`,
      data: site.metrics,
      expandable: true,
      expanded,
      onToggle: () => toggle(site.host),
    });
    if (!expanded) continue;
    for (const funnel of site.funnels) {
      rows.push({
        key: `${site.host}/${funnel.funnelId}`,
        depth: 1,
        label: funnel.name,
        sublabel: funnel.metrics.lp2Base > 0 ? 'LP1 → LP2 → Checkout' : 'LP1 → Checkout',
        data: funnel.metrics,
      });
    }
  }
  const funnelCount = sites.reduce((n, s) => n + s.funnels.length, 0);
  const warning = currencyIssue ? 'Some revenue has no exchange rate for its day and is left out' : undefined;
  return (
    <MetricsTable
      mode="page"
      keyHeader="Site / Funnel"
      rows={rows}
      total={sites.length ? total : null}
      totalWarning={warning}
      currency={currency}
      emptyText="No funnel traffic in this range."
      footer={
        <>
          <span>{sites.length} sites · {funnelCount} funnels · {rows.length} rows</span>
          <span>Hover Order / Paid for buyer countries · Revenue in {currency}</span>
        </>
      }
    />
  );
}
