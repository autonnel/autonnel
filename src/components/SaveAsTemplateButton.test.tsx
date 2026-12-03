import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => {
  class ApiCallError extends Error {
    constructor(readonly status: number, message: string) {
      super(message);
    }
  }
  return { apiCall: vi.fn(), ApiCallError };
});
vi.mock('@/lib/api/client', () => ({ apiCall: h.apiCall, ApiCallError: h.ApiCallError }));

import SaveAsTemplateButton from './SaveAsTemplateButton';

beforeEach(() => vi.clearAllMocks());

function open(beforeSave?: () => Promise<void>) {
  render(<SaveAsTemplateButton pageId="p1" pageName="V1104" beforeSave={beforeSave} />);
  fireEvent.click(screen.getByRole('button', { name: 'Save as template' }));
  return screen.getByLabelText('Template name') as HTMLInputElement;
}

describe('SaveAsTemplateButton', () => {
  it('opens the dialog with the page name prefilled', () => {
    expect(open().value).toBe('V1104');
  });

  it('posts the name and shows the saved message', async () => {
    h.apiCall.mockResolvedValue({ id: 't1', name: 'My tpl' });
    const input = open();
    fireEvent.change(input, { target: { value: 'My tpl' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved as template "My tpl"')).toBeTruthy();
    expect(h.apiCall).toHaveBeenCalledWith('POST /api/page/:pageId/save-as-template', { name: 'My tpl' }, { params: { pageId: 'p1' } });
  });

  it('awaits beforeSave before posting', async () => {
    const order: string[] = [];
    h.apiCall.mockImplementation(async () => {
      order.push('post');
      return { id: 't1', name: 'V1104' };
    });
    open(async () => {
      await new Promise((r) => setTimeout(r, 10));
      order.push('flush');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(order).toEqual(['flush', 'post']));
  });

  it('shows an api error inline', async () => {
    h.apiCall.mockRejectedValue(new h.ApiCallError(400, 'Only component (Puck) pages can be saved as templates'));
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Only component (Puck) pages can be saved as templates')).toBeTruthy();
  });
});

describe('SaveAsTemplateButton beforeSave failure', () => {
  it('does not post when beforeSave fails and shows its message', async () => {
    open(async () => {
      throw new Error('Could not save your latest changes. Try again.');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Could not save your latest changes. Try again.')).toBeTruthy();
    expect(h.apiCall).not.toHaveBeenCalled();
  });
});

describe('SaveAsTemplateButton sizes', () => {
  it('renders an icon-only row button with a tooltip', () => {
    render(<SaveAsTemplateButton pageId="p1" pageName="V1104" />);
    const btn = screen.getByRole('button', { name: 'Save as template' });
    expect(btn.getAttribute('title')).toBe('Save as template');
    expect(btn.textContent).toBe('');
  });

  it('renders a text button in the toolbar', () => {
    render(<SaveAsTemplateButton pageId="p1" pageName="V1104" size="toolbar" />);
    expect(screen.getByRole('button', { name: 'Save as template' }).textContent).toBe('Save as template');
  });
});
