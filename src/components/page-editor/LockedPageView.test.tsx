import { describe, it, expect } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { LockedPageView } from './LockedPageView';

describe('LockedPageView', () => {
  it('shows who locked the page and offers preview and unlock', () => {
    render(
      <LockedPageView
        pageId="p1"
        pageName="Checkout V1"
        lockedAt="2026-12-01T00:00:00.000Z"
        lockedBy="ops@example.com"
        previewHref="https://shop.example/checkout"
        backHref="/pages"
        canLock={true}
      />,
    );
    expect(screen.getByText(/This page is locked/)).toBeTruthy();
    expect(screen.getByText('Locked 2026-12-01 00:00 UTC by ops@example.com')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Preview' }).getAttribute('href')).toBe('https://shop.example/checkout');
    expect(screen.getByRole('button', { name: 'Unlock page' })).toBeTruthy();
  });

  it('hides unlock without the permission', () => {
    render(<LockedPageView pageId="p1" pageName="X" lockedAt="2026-12-01T00:00:00.000Z" lockedBy={null} previewHref={null} backHref="/pages" canLock={false} />);
    expect(screen.queryByRole('button', { name: 'Unlock page' })).toBeNull();
  });
});
