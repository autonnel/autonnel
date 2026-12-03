import { describe, it, expect } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import MetricsTable from './MetricsTable';
import { adColumns } from './columns';
import { emptyFunnelMetrics } from '@/lib/analytics/funnel-metrics';

const data = { ...emptyFunnelMetrics(), spend: 1000, impressions: 100, linkClicks: 10 };

function cellOf(testId: string): HTMLTableCellElement {
  return screen.getByTestId(testId).closest('td') as HTMLTableCellElement;
}

describe('MetricsTable adornments', () => {
  it('renders a row adornment inside its column cell only', () => {
    render(
      <MetricsTable
        mode="ad"
        keyHeader="Campaign"
        currency="USD"
        rows={[{ key: 'c1', depth: 0, label: 'C1', data, adornments: { spend: <span data-testid="row-mark" /> } }]}
        total={data}
        totalAdornments={{ spend: <span data-testid="total-mark" /> }}
      />,
    );
    expect(screen.getAllByTestId('row-mark')).toHaveLength(1);
    expect(screen.getAllByTestId('total-mark')).toHaveLength(1);
    const headers = [...document.querySelectorAll('thead tr:last-child th')].map((th) => th.textContent ?? '');
    const spendIndex = headers.findIndex((t) => t.startsWith('Spend'));
    const rowCells = [...cellOf('row-mark').parentElement!.children];
    const totalCells = [...cellOf('total-mark').parentElement!.children];
    const offset = rowCells.length - headers.length;
    expect(rowCells.indexOf(cellOf('row-mark'))).toBe(spendIndex + offset);
    expect(totalCells.indexOf(cellOf('total-mark'))).toBe(spendIndex + offset);
    expect(cellOf('row-mark').textContent).toContain('10.00');
  });
});

describe('MetricsTable columns', () => {
  const rowsOf = (extra: Record<string, number>) => [{ key: 'c1', depth: 0, label: 'C1', data: { ...data, extra } }];

  it('uses caller columns and passes extra values through', () => {
    render(
      <MetricsTable
        mode="ad"
        keyHeader="Campaign"
        currency="USD"
        rows={rowsOf({ x: 7 })}
        total={data}
        columns={(ctx) => [...adColumns(ctx), { id: 'x', band: 'result', header: 'Extra', value: (d) => ({ text: String(d.extra?.x ?? 0) }) }]}
      />,
    );
    const headers = [...document.querySelectorAll('thead th')].map((th) => th.textContent ?? '');
    expect(headers.some((t) => t.includes('Extra'))).toBe(true);
    expect(headers.some((t) => t.includes('Checkout UV'))).toBe(false);
    expect(document.querySelector('tbody tr')!.textContent).toContain('7');
  });

  it('defaults to built-in columns', () => {
    render(<MetricsTable mode="ad" keyHeader="Campaign" currency="USD" rows={rowsOf({})} total={data} />);
    const headers = [...document.querySelectorAll('thead th')].map((th) => th.textContent ?? '');
    expect(headers.some((t) => t.includes('Checkout UV'))).toBe(true);
  });
});
