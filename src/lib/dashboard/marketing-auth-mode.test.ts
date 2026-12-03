import { describe, it, expect } from 'vitest';
import { adAuthMode, authModeLabel } from './marketing-helpers';
import { FAR_FUTURE_MS } from '@/modules/acquisition-ads/application/create-token-connection.service';

const now = new Date('2026-11-17T00:00:00Z');

describe('adAuthMode', () => {
  it('treats the far-future expiry written by token connections as token', () => {
    expect(adAuthMode(new Date(now.getTime() + FAR_FUTURE_MS), now)).toBe('token');
  });

  it('treats a normal OAuth expiry as oauth, including an already expired one', () => {
    expect(adAuthMode(new Date(now.getTime() + 60 * 24 * 3600 * 1000), now)).toBe('oauth');
    expect(adAuthMode(new Date(now.getTime() - 1000), now)).toBe('oauth');
  });

  it('labels the modes', () => {
    expect(authModeLabel('oauth')).toBe('OAuth');
    expect(authModeLabel('token')).toBe('Token');
  });
});
