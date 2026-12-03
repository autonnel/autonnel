import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';

const h = vi.hoisted(() => {
  class ApiCallError extends Error {
    constructor(readonly status: number, message: string) {
      super(message);
    }
  }
  return { apiCall: vi.fn(), ApiCallError };
});

vi.mock('@/lib/api/client', () => ({ apiCall: h.apiCall, ApiCallError: h.ApiCallError }));
vi.mock('@/components/pages/DomainMultiSelect', () => ({
  default: () => null,
  useCreateDomainSelection: () => ({
    domains: [],
    loaded: true,
    failed: false,
    selected: [],
    setSelected: () => {},
    defaultId: null,
    setDefaultId: () => {},
    host: null,
    requestValue: undefined,
    defaultRequestValue: undefined,
  }),
}));
vi.mock('./MarketplaceSection', () => ({ default: () => null }));

import ComponentPagePanel from './ComponentPagePanel';

const saved = {
  id: 't1',
  key: 'custom:t1',
  name: 'Popular Checkout (V1104) - orangepar',
  pageType: 'CHECKOUT',
  defaultSlug: 'rovelia-checkout',
  createdAt: '2026-11-27T00:00:00.000Z',
  createdBy: 'Alice',
};

function respond(list: { templates: unknown[]; canDelete: boolean } | Error, create?: unknown) {
  h.apiCall.mockImplementation(async (key: string) => {
    if (key === 'GET /api/page-templates') {
      if (list instanceof Error) throw list;
      return list;
    }
    if (key === 'POST /api/page') {
      if (create instanceof Error) throw create;
      return { id: 'n1' };
    }
    if (key === 'DELETE /api/page-templates/:templateId') return { success: true };
    throw new Error(`unexpected ${key}`);
  });
}

function renderPanel() {
  const onCreated = vi.fn();
  render(
    <ComponentPagePanel onCancel={() => {}} onBack={() => {}} onCreated={onCreated} redirectAfterCreate={false} />,
  );
  return { onCreated };
}

async function createFromSaved() {
  const card = await screen.findByTestId('template-card-saved');
  fireEvent.click(card);
  fireEvent.click(screen.getByTestId('template-continue'));
  fireEvent.click(screen.getByRole('button', { name: /Create Page/ }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ComponentPagePanel saved templates', () => {
  it('renders a saved template card', async () => {
    respond({ templates: [saved], canDelete: false });
    renderPanel();
    const card = await screen.findByTestId('template-card-saved');
    expect(within(card).getByText('Popular Checkout (V1104) - orangepar')).toBeTruthy();
    expect(within(card).getByText(/Saved by Alice/)).toBeTruthy();
  });

  it('creates a page with templateId and no templateName', async () => {
    respond({ templates: [saved], canDelete: false });
    const { onCreated } = renderPanel();
    await createFromSaved();
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    const [, body] = h.apiCall.mock.calls.find(([k]) => k === 'POST /api/page')!;
    expect(body).toMatchObject({ templateId: 't1', type: 'checkout', name: saved.name });
    expect(body.slug).toMatch(/^rovelia-checkout/);
    expect(body).not.toHaveProperty('templateName');
  });

  it('hides the delete icon without canDelete', async () => {
    respond({ templates: [saved], canDelete: false });
    renderPanel();
    await screen.findByTestId('template-card-saved');
    expect(screen.queryByLabelText('Delete template')).toBeNull();
  });

  it('deletes a saved template after confirming', async () => {
    respond({ templates: [saved], canDelete: true });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderPanel();
    fireEvent.click(await screen.findByLabelText('Delete template'));
    await waitFor(() => expect(screen.queryByTestId('template-card-saved')).toBeNull());
    expect(h.apiCall).toHaveBeenCalledWith('DELETE /api/page-templates/:templateId', null, { params: { templateId: 't1' } });
    expect(window.confirm).toHaveBeenCalledWith(
      'Delete template "Popular Checkout (V1104) - orangepar"? Pages created from it are not affected.',
    );
  });

  it('keeps built-in templates when the saved list fails', async () => {
    respond(new Error('boom'), undefined);
    renderPanel();
    expect(await screen.findByText('Could not load saved templates')).toBeTruthy();
    expect(screen.getAllByTestId(/template-card-(funnel|store|utility)/).length).toBeGreaterThan(0);
  });

  it('shows the error when the template was deleted meanwhile', async () => {
    respond({ templates: [saved], canDelete: false }, new h.ApiCallError(404, 'Template not found'));
    renderPanel();
    await createFromSaved();
    expect(await screen.findByText('Template not found')).toBeTruthy();
  });
});
