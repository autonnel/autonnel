import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { PublishNoticeBar } from './PublishNoticeBar';

describe('PublishNoticeBar', () => {
  it('shows the message and action link, and dismisses', () => {
    const onDismiss = vi.fn();
    render(
      <PublishNoticeBar
        notice={{ id: 'n', message: 'Published. Password: abc12345', actionLabel: 'Upgrade to go live', actionHref: '/settings/billing' }}
        onDismiss={onDismiss}
      />,
    );
    expect(screen.getByRole('status').textContent).toContain('Password: abc12345');
    expect(screen.getByRole('link', { name: 'Upgrade to go live' }).getAttribute('href')).toBe('/settings/billing');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it('omits the link when the notice has no action', () => {
    render(<PublishNoticeBar notice={{ id: 'n', message: 'Heads up' }} onDismiss={() => {}} />);
    expect(screen.queryByRole('link')).toBeNull();
  });
});
