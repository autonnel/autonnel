import * as React from 'react';
import type { MetricsRowData } from '@/lib/analytics/funnel-metrics';
import { BAND_LABEL, buildColumns, presentKeys, type Band, type CellValue, type Column, type ColumnContext, type GroupId, type TableMode } from './columns';

export interface MetricsTableRow {
  key: string;
  depth: number;
  label: string;
  sublabel?: string;
  tag?: string;
  data?: MetricsRowData;
  // Placeholder line for a loading or failed child list.
  status?: { text: string; onRetry?: () => void };
  expandable?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  onOpen?: () => void;
  warning?: string;
  // Rendered immediately before the label, e.g. a thumbnail.
  leading?: React.ReactNode;
  // Badges or markers shown after the label.
  extra?: React.ReactNode;
  // Markers rendered after a cell value, keyed by column id.
  adornments?: Partial<Record<string, React.ReactNode>>;
}

export interface MetricsTableProps {
  mode: TableMode;
  keyHeader: string;
  rows: MetricsTableRow[];
  total: MetricsRowData | null;
  totalWarning?: string;
  totalAdornments?: Partial<Record<string, React.ReactNode>>;
  currency: string;
  emptyText?: string;
  columns?: (ctx: ColumnContext) => Column[];
  footer?: React.ReactNode;
}

const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ');

const BAND_BG: Record<Band, string> = {
  platform: 'bg-[#EDF4FC]',
  seam: 'bg-[#FAF7E9]',
  funnel: 'bg-[#EDF8F3]',
  result: 'bg-[#F3EFFB]',
};

const KEY_CELL = 'sticky left-0 z-[1] text-left min-w-[220px] max-w-[280px]';

function edges(cols: Column[]): boolean[] {
  return cols.map((c, i) => i === 0 || c.band !== cols[i - 1].band);
}

type Anchor = { right: number; top: number; bottom: number };

// Fixed position: the table's scroll container would clip an absolutely positioned tip.
function CountryTip({ value, anchor }: { value: NonNullable<CellValue['countries']>; anchor: Anchor }) {
  const above = anchor.top > 220;
  const style: React.CSSProperties = {
    right: Math.max(8, window.innerWidth - anchor.right),
    ...(above ? { bottom: window.innerHeight - anchor.top + 6 } : { top: anchor.bottom + 6 }),
  };
  return (
    <span
      role="tooltip"
      style={style}
      className="pointer-events-none fixed z-50 block min-w-[180px] whitespace-nowrap rounded-[7px] border border-ds-line bg-ds-card px-3 py-2 text-left text-[12px] font-normal text-ds-ink shadow-lg"
    >
      <span className="mb-1 block font-medium">{value.title}</span>
      {value.lines.length === 0 ? (
        <span className="block text-ds-muted">No orders</span>
      ) : (
        value.lines.map((l) => (
          <span key={l.code} className="flex justify-between gap-4">
            <span>{l.name}{l.code !== 'ZZ' && <span className="text-ds-muted"> {l.code}</span>}</span>
            <span className="tabular-nums">{Math.round(l.count)}</span>
          </span>
        ))
      )}
      <span className="mt-1 flex justify-between gap-4 border-t border-ds-line pt-1 text-ds-muted">
        <span>Total</span>
        <span className="tabular-nums">{Math.round(value.total)}</span>
      </span>
    </span>
  );
}

function CountryButton({ value }: { value: CellValue }) {
  const [anchor, setAnchor] = React.useState<Anchor | null>(null);
  const show = (e: React.SyntheticEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setAnchor({ right: r.right, top: r.top, bottom: r.bottom });
  };
  const hide = () => setAnchor(null);
  return (
    <button
      type="button"
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      className="tabular-nums underline decoration-dotted decoration-ds-muted underline-offset-4 hover:text-ds-accent"
    >
      {value.text}
      {anchor && value.countries && <CountryTip value={value.countries} anchor={anchor} />}
    </button>
  );
}

function Cell({ value }: { value: CellValue }) {
  const main = value.flag ? (
    <span className="inline-block rounded-[3px] bg-[#FFF0E8] px-1 text-[#954017]" title="Above 100%, kept as recorded">{value.text} !</span>
  ) : value.countries ? (
    <CountryButton value={value} />
  ) : (
    value.text
  );
  return (
    <>
      {main}
      {value.sub !== undefined && <span className="mt-0.5 block text-[11px] text-ds-muted">{value.sub}</span>}
    </>
  );
}

function Caret({ open }: { open: boolean }) {
  return <span aria-hidden="true" className="inline-block w-3 text-ds-muted">{open ? '▾' : '▸'}</span>;
}

function HeaderLabel({ col, open, onToggle }: { col: Column; open: boolean; onToggle: (g: GroupId) => void }) {
  const label = (
    <>
      <span>{col.header}</span>
      {col.toggle && <span aria-hidden="true" className="ml-1 text-[10px]">{open ? '▾' : '▸'}</span>}
    </>
  );
  return (
    <>
      {col.toggle ? (
        <button
          type="button"
          aria-expanded={open}
          title={col.hint}
          onClick={() => onToggle(col.toggle!)}
          className={cx('whitespace-nowrap rounded-[5px] px-1 text-ds-accent hover:underline', open && 'bg-ds-card')}
        >
          {label}
        </button>
      ) : (
        <span title={col.hint}>{label}</span>
      )}
      {col.subHeader && <span className="mt-0.5 block text-[11px] font-normal text-ds-muted">{col.subHeader}</span>}
    </>
  );
}

export default function MetricsTable({ mode, keyHeader, rows, total, totalWarning, totalAdornments, currency, emptyText, footer, columns }: MetricsTableProps) {
  const [open, setOpen] = React.useState<ReadonlySet<GroupId>>(new Set());
  const all = React.useMemo(() => {
    const data = rows.flatMap((r) => (r.data ? [r.data] : []));
    return total ? [...data, total] : data;
  }, [rows, total]);
  const { methods, upsells } = React.useMemo(() => presentKeys(all), [all]);
  const cols = (columns ?? buildColumns)({ mode, currency, open, methods, upsells });
  const edge = edges(cols);
  const toggleGroup = (g: GroupId) => {
    const next = new Set(open);
    if (next.has(g)) next.delete(g);
    else next.add(g);
    setOpen(next);
  };
  const bands = mode === 'ad' ? (['platform', 'seam', 'funnel', 'result'] as Band[]).filter((b) => cols.some((c) => c.band === b)) : [];
  const edgeClass = (i: number) => (edge[i] && mode === 'ad' ? 'border-l border-ds-line' : '');

  return (
    <div className="w-full">
      <div className="w-full overflow-x-auto">
        <table className="w-full border-separate border-spacing-0 text-[12px] tabular-nums">
          <thead>
            {mode === 'ad' && (
              <tr>
                <th rowSpan={2} scope="col" className={cx(KEY_CELL, 'z-[2] border-b border-ds-line bg-ds-surface2 px-3 py-2 font-medium text-ds-ink')}>
                  {keyHeader}
                </th>
                {bands.map((b) => (
                  <th
                    key={b}
                    scope="colgroup"
                    colSpan={cols.filter((c) => c.band === b).length}
                    className={cx('border-l border-ds-line px-2 py-1.5 text-center text-[11px] font-medium uppercase tracking-[0.04em] text-ds-slate', BAND_BG[b])}
                  >
                    {BAND_LABEL[b]}
                  </th>
                ))}
              </tr>
            )}
            <tr>
              {mode === 'page' && (
                <th scope="col" className={cx(KEY_CELL, 'z-[2] border-b border-ds-line bg-ds-surface2 px-3 py-2 font-medium text-ds-ink')}>
                  {keyHeader}
                </th>
              )}
              {cols.map((c, i) => (
                <th
                  key={c.id}
                  scope="col"
                  className={cx(
                    'whitespace-nowrap border-b border-ds-line px-2.5 py-2 text-right align-bottom font-medium text-ds-ink',
                    mode === 'ad' ? BAND_BG[c.band] : 'bg-ds-surface2',
                    edgeClass(i),
                  )}
                >
                  <HeaderLabel col={c} open={!!c.toggle && open.has(c.toggle)} onToggle={toggleGroup} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={cols.length + 1} className="px-6 py-10 text-center text-[13px] text-ds-muted">{emptyText ?? 'No data in this range.'}</td>
              </tr>
            )}
            {rows.map((row) => {
              const top = row.depth === 0;
              const rowBg = top ? 'bg-ds-surface2' : 'bg-ds-card';
              const indent = { paddingLeft: `${12 + row.depth * 18}px` };
              if (row.status) {
                return (
                  <tr key={row.key}>
                    <td colSpan={cols.length + 1} className="border-b border-ds-line bg-ds-card py-2 text-[12px] text-ds-muted" style={indent}>
                      {row.status.text}
                      {row.status.onRetry && (
                        <button type="button" onClick={row.status.onRetry} className="ml-2 text-ds-accent hover:underline">Retry</button>
                      )}
                    </td>
                  </tr>
                );
              }
              return (
                <tr key={row.key} className="group/row">
                  <td className={cx(KEY_CELL, rowBg, 'border-b border-ds-line py-2.5 pr-3', top && 'font-medium')} style={indent}>
                    <div className="flex items-start gap-1">
                      {row.expandable ? (
                        <button
                          type="button"
                          aria-expanded={!!row.expanded}
                          aria-label={`${row.expanded ? 'Collapse' : 'Expand'} ${row.label}`}
                          onClick={row.onToggle}
                          className="mt-px shrink-0 hover:text-ds-ink"
                        >
                          <Caret open={!!row.expanded} />
                        </button>
                      ) : (
                        <span className="inline-block w-3 shrink-0" />
                      )}
                      <span className="min-w-0">
                        <span className="flex items-center gap-1.5">
                          {row.leading && <span className="shrink-0">{row.leading}</span>}
                          {row.tag && <span className="shrink-0 text-[11px] font-normal text-ds-muted">{row.tag}</span>}
                          {row.onOpen ? (
                            <button type="button" onClick={row.onOpen} title={row.label} className="block truncate text-left hover:text-ds-accent hover:underline">
                              {row.label}
                            </button>
                          ) : (
                            <span className="block truncate" title={row.label}>{row.label}</span>
                          )}
                          {row.warning && <span className="shrink-0 text-ds-warn" title={row.warning}>⚠</span>}
                          {row.extra}
                        </span>
                        {row.sublabel && <span className="mt-0.5 block truncate text-[11px] font-normal text-ds-muted">{row.sublabel}</span>}
                      </span>
                    </div>
                  </td>
                  {cols.map((c, i) => (
                    <td key={c.id} className={cx(rowBg, 'whitespace-nowrap border-b border-ds-line px-2.5 py-2.5 text-right align-middle text-ds-ink', edgeClass(i))}>
                      {row.data ? <Cell value={c.value(row.data)} /> : '-'}
                      {row.adornments?.[c.id]}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
          {total && (
            <tfoot>
              <tr>
                <td className={cx(KEY_CELL, 'border-t border-ds-line bg-ds-surface2 px-3 py-2.5 font-medium text-ds-ink')}>
                  Total{totalWarning && <span className="ml-1.5 text-ds-warn" title={totalWarning}>⚠</span>}
                </td>
                {cols.map((c, i) => (
                  <td key={c.id} className={cx('whitespace-nowrap border-t border-ds-line bg-ds-surface2 px-2.5 py-2.5 text-right font-medium text-ds-ink', edgeClass(i))}>
                    <Cell value={c.value(total)} />
                    {totalAdornments?.[c.id]}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {footer && <div className="flex flex-wrap justify-between gap-2 px-4 py-2.5 text-[11.5px] text-ds-muted">{footer}</div>}
    </div>
  );
}
