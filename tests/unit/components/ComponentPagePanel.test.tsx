// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, screen, waitFor } from '@testing-library/react';
import ComponentPagePanel from '@/components/page-create/ComponentPagePanel';

describe('ComponentPagePanel', () => {
  it('creates a PUCK page from the selected template', async () => {
    const onCreated = vi.fn();
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 201,
      json: async () => ({ id: 'page-1', name: 'Landing Page · Skincare' }),
    } as any)) as any;
    render(
      <ComponentPagePanel
        onCancel={() => {}}
        onBack={() => {}}
        onCreated={onCreated}
        redirectAfterCreate={false}
      />,
    );

    fireEvent.click(screen.getByText('Landing Page · Skincare'));
    fireEvent.click(screen.getByTestId('template-continue'));
    fireEvent.click(screen.getByText('Create Page'));

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith('/api/page', expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"editorType":"PUCK"'),
      }));
      expect(onCreated).toHaveBeenCalledWith({ id: 'page-1', name: 'Landing Page · Skincare' });
    });
  });

  it('sends the checked domains, including none when the primary is unchecked', async () => {
    global.fetch = vi.fn(async (url: any) => {
      if (String(url) === '/api/page/domains') {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { id: 'd1', host: 'shop.example.com', isPrimary: true, pageCount: 0 },
            { id: 'd2', host: 'eu.example.com', isPrimary: false, pageCount: 0 },
          ],
        } as any;
      }
      return { ok: true, status: 201, json: async () => ({ id: 'page-1' }) } as any;
    }) as any;
    render(
      <ComponentPagePanel onCancel={() => {}} onBack={() => {}} onCreated={() => {}} redirectAfterCreate={false} />,
    );

    fireEvent.click(screen.getByText('Landing Page · Skincare'));
    fireEvent.click(screen.getByTestId('template-continue'));
    const primary = (await screen.findByLabelText('shop.example.com')) as HTMLInputElement;
    await waitFor(() => expect(primary.checked).toBe(true));
    expect(screen.getByText(/^URL: https:\/\/shop\.example\.com\//)).toBeTruthy();

    fireEvent.click(primary);
    expect(screen.getByText(/^No domain selected/)).toBeTruthy();
    fireEvent.click(screen.getByText('Create Page'));

    await waitFor(() => {
      const post = (global.fetch as any).mock.calls.find((c: any[]) => c[0] === '/api/page');
      expect(JSON.parse(post[1].body).domainIds).toEqual([]);
    });
  });
});
