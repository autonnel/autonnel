import * as React from 'react';
import { cn } from '@/lib/utils';
import { dsFieldClass, dsSelectClass } from '@/components/primitives/field-styles';
import { timezoneLabel } from '@/lib/constants/timezone';

export interface RangePresetOption {
  value: string;
  label: string;
}

export interface TimezoneField {
  value: string;
  // Without a label, fixed offsets show as UTC+8 and other zones by their IANA name.
  options: Array<{ value: string; label?: string }>;
}

interface Bounds {
  fromMin?: string;
  fromMax?: string;
  toMin?: string;
  toMax?: string;
}

// The rolling windows of the server-rendered Analytics pages (resolveAnalyticsWindow).
export const WINDOW_PRESETS: RangePresetOption[] = [
  { value: '24h', label: '24h' },
  { value: '7d', label: '7d' },
  { value: '30d', label: '30d' },
];

const LABEL = 'text-[11.5px] uppercase tracking-[0.02em] text-ds-muted';

function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label className={LABEL} htmlFor={htmlFor}>{label}</label>
      {children}
    </div>
  );
}

function Presets({ presets, active, onPick }: { presets: RangePresetOption[]; active: string; onPick: (value: string) => void }) {
  return (
    <div role="radiogroup" aria-label="Quick range" className="inline-flex h-8 overflow-hidden rounded-[7px] border border-ds-line">
      {presets.map((p, i) => (
        <button
          key={p.value}
          type="button"
          role="radio"
          aria-checked={active === p.value}
          onClick={() => onPick(p.value)}
          className={cn(
            'px-3 text-[12.5px] font-medium',
            i > 0 && 'border-l border-ds-line',
            active === p.value ? 'bg-ds-ink text-ds-card' : 'bg-ds-card text-ds-slate hover:bg-[#F9FAFB]',
          )}
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}

const DATE = cn(dsFieldClass, 'h-8 w-[140px]');
const TZ = cn(dsSelectClass, 'h-8 min-w-[110px]');

export interface RangeFieldsProps extends Bounds {
  presets: RangePresetOption[];
  // The active preset value, or '' for a custom range.
  range: string;
  from: string;
  to: string;
  timezone?: TimezoneField;
  onPreset: (value: string) => void;
  onFrom: (value: string) => void;
  onTo: (value: string) => void;
  onTimezone?: (value: string) => void;
}

// Quick range, From, To and Timezone as used across Analytics, for pages that load data client-side.
export default function RangeFields(p: RangeFieldsProps) {
  const id = React.useId();
  return (
    <>
      <Field label="Quick range">
        <Presets presets={p.presets} active={p.range} onPick={p.onPreset} />
      </Field>
      <Field label="From" htmlFor={`${id}-from`}>
        <input id={`${id}-from`} type="date" className={DATE} value={p.from} min={p.fromMin} max={p.fromMax}
          onChange={(e) => e.target.value && p.onFrom(e.target.value)} />
      </Field>
      <Field label="To" htmlFor={`${id}-to`}>
        <input id={`${id}-to`} type="date" className={DATE} value={p.to} min={p.toMin} max={p.toMax}
          onChange={(e) => e.target.value && p.onTo(e.target.value)} />
      </Field>
      {p.timezone && (
        <Field label="Timezone" htmlFor={`${id}-tz`}>
          <select id={`${id}-tz`} className={TZ} value={p.timezone.value} onChange={(e) => p.onTimezone?.(e.target.value)}>
            {p.timezone.options.map((o) => <option key={o.value} value={o.value}>{o.label ?? timezoneLabel(o.value)}</option>)}
          </select>
        </Field>
      )}
    </>
  );
}

export interface RangeFormFieldsProps {
  presets: RangePresetOption[];
  range: string;
  start: string;
  end: string;
  timezone?: TimezoneField;
}

// The same fields inside a GET form: a preset or timezone change submits right away; dates wait for Apply.
// Field names are range, start, end and tz.
export function RangeFormFields({ presets, range, start, end, timezone }: RangeFormFieldsProps) {
  const anchor = React.useRef<HTMLInputElement>(null);
  const id = React.useId();
  const submit = (patch: Record<string, string>) => {
    const form = anchor.current?.form;
    if (!form) return;
    for (const [name, value] of Object.entries(patch)) {
      const field = form.elements.namedItem(name);
      if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement) field.value = value;
    }
    form.submit();
  };
  return (
    <>
      <input ref={anchor} type="hidden" name="range" defaultValue={range} />
      <Field label="Quick range">
        <Presets presets={presets} active={range} onPick={(value) => submit({ range: value, start: '', end: '' })} />
      </Field>
      <Field label="From" htmlFor={`${id}-from`}>
        <input id={`${id}-from`} type="date" name="start" defaultValue={start} className={DATE} />
      </Field>
      <Field label="To" htmlFor={`${id}-to`}>
        <input id={`${id}-to`} type="date" name="end" defaultValue={end} className={DATE} />
      </Field>
      {timezone && (
        <Field label="Timezone" htmlFor={`${id}-tz`}>
          <select id={`${id}-tz`} name="tz" defaultValue={timezone.value} className={TZ} onChange={() => anchor.current?.form?.submit()}>
            {timezone.options.map((o) => <option key={o.value} value={o.value}>{o.label ?? timezoneLabel(o.value)}</option>)}
          </select>
        </Field>
      )}
    </>
  );
}
