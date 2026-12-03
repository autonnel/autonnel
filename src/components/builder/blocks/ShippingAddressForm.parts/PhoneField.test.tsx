import { describe, it, expect, vi } from 'vitest';
import React, { useState } from 'react';
import { render, fireEvent, act } from '@testing-library/react';

const geo = vi.hoisted(() => ({ calls: 0 }));
vi.mock('@/lib/api/client', () => ({
  apiCall: vi.fn(async () => {
    geo.calls++;
    return { country: 'GB' };
  }),
}));

import { PhoneField } from './PhoneField';

function Harness({ detect = true, fallback = 'US' }: { detect?: boolean; fallback?: string }) {
  const [value, setValue] = useState('');
  return (
    <>
      <PhoneField
        value={value}
        onChange={setValue}
        fallbackCountry={fallback}
        required
        placeholder=""
        fieldStyle={{}}
        detectCountry={detect}
      />
      <output data-testid="value">{value}</output>
    </>
  );
}

const flush = () => act(async () => {});
const select = (c: HTMLElement) => c.querySelector('select[name="phoneCountry"]') as unknown as HTMLSelectElement;
const national = (c: HTMLElement) => c.querySelector('input[name="phoneNational"]') as HTMLInputElement;
const hidden = (c: HTMLElement) => c.querySelector('input[name="phone"]') as HTMLInputElement;

describe('PhoneField', () => {
  it('uses the address country until detection is allowed', () => {
    const { container } = render(<Harness detect={false} fallback="RO" />);
    expect(select(container).value).toBe('RO');
    expect(container.textContent).toContain('+40');
  });

  it('preselects the IP country and submits the number with its calling code', async () => {
    const { container, getByTestId } = render(<Harness />);
    await flush();
    expect(select(container).value).toBe('GB');
    fireEvent.change(national(container), { target: { value: '07700 900123' } });
    expect(hidden(container).value).toBe('+44 7700 900123');
    expect(getByTestId('value').textContent).toBe('+44 7700 900123');
    expect(geo.calls).toBe(1);
  });

  it('keeps the buyer choice over the detected country', async () => {
    const { container } = render(<Harness />);
    await flush();
    fireEvent.change(select(container), { target: { value: 'DE' } });
    fireEvent.change(national(container), { target: { value: '030 1234567' } });
    expect(hidden(container).value).toBe('+49 30 1234567');
  });

  it('moves a pasted international number onto its country', async () => {
    const { container } = render(<Harness />);
    await flush();
    fireEvent.change(national(container), { target: { value: '+40 712 345 678' } });
    expect(select(container).value).toBe('RO');
    expect(national(container).value).toBe('712345678');
    expect(hidden(container).value).toBe('+40 712345678');
  });

  it('submits nothing while the number is empty', async () => {
    const { container } = render(<Harness />);
    await flush();
    expect(hidden(container).value).toBe('');
  });
});
