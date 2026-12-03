import { describe, it, expect, vi, beforeEach } from 'vitest';

const getConfig = vi.fn();
const findTenantDomain = vi.fn();
const findPrimary = vi.fn();
vi.mock('@/lib/config/get-config', () => ({ getConfig: (key: string) => getConfig(key) }));
vi.mock('@/lib/branding/domain-identity', () => ({ findTenantDomain: (host: unknown) => findTenantDomain(host) }));
vi.mock('@/lib/db', () => ({ getBasePrisma: () => ({ domain: { findFirst: () => findPrimary() } }) }));
vi.mock('@/lib/repositories/tenant-helpers', () => ({ withTenantWhere: (w: unknown) => w }));
vi.mock('@/lib/services/credentials-crypto', () => ({
  decryptCredentials: (v: string) => JSON.parse(v),
  encryptCredentials: (v: unknown) => JSON.stringify(v),
}));

import { TenantConfigAdapter } from './tenant-config.adapter';
import { ChannelType } from '../domain/value-objects';

const domainRow = (over: Record<string, unknown>) => ({
  host: 'shop-b.example.com', storeName: null, logoUrl: null, fromEmail: null, fromName: null, replyTo: null, ...over,
});

describe('TenantConfigAdapter', () => {
  beforeEach(() => {
    getConfig.mockReset();
    findTenantDomain.mockReset().mockResolvedValue(null);
    findPrimary.mockReset().mockResolvedValue(null);
  });

  it('sends host-less mail as the primary domain', async () => {
    getConfig.mockResolvedValue({ fromEmail: 'a@shop.com' });
    findPrimary.mockResolvedValue(domainRow({ host: 'shop-a.com', fromEmail: 'hi@shop-a.com' }));
    const { sender } = await new TenantConfigAdapter().defaultSender(ChannelType.EMAIL);
    expect(sender.fromAddress).toBe('hi@shop-a.com');
    expect(sender.fromName).toBe('shop-a.com');
  });

  it('routes through the domain\'s own provider, else the shared config', async () => {
    getConfig.mockResolvedValue({ provider: 'cloudflare', fallbackProvider: 'resend' });
    findTenantDomain.mockResolvedValue(domainRow({ emailTransport: { provider: 'RESEND', credentials: JSON.stringify({ apiKey: 're_1' }) } }));
    expect(await new TenantConfigAdapter().channelProviders(ChannelType.EMAIL, 'shop-b.example.com')).toEqual({ primary: 'resend' });
    findTenantDomain.mockResolvedValue(domainRow({}));
    expect(await new TenantConfigAdapter().channelProviders(ChannelType.EMAIL, 'shop-b.example.com')).toEqual({ primary: 'cloudflare', fallback: 'resend' });
  });

  it('drops an empty reply-to saved by the settings form', async () => {
    getConfig.mockResolvedValue({ fromEmail: 'a@shop.com', fromName: 'Shop', replyTo: '' });
    const { sender } = await new TenantConfigAdapter().defaultSender(ChannelType.EMAIL);
    expect(sender.replyTo).toBeUndefined();
  });

  it('keeps a configured reply-to', async () => {
    getConfig.mockResolvedValue({ fromEmail: 'a@shop.com', replyTo: ' help@shop.com ' });
    const { sender } = await new TenantConfigAdapter().defaultSender(ChannelType.EMAIL);
    expect(sender.replyTo).toBe('help@shop.com');
  });

  it('sends as the domain identity when the sale host has its own from address', async () => {
    getConfig.mockResolvedValue({ fromEmail: 'a@shop.com', fromName: 'Shop A', replyTo: 'help@shop.com' });
    findTenantDomain.mockResolvedValue(domainRow({ fromEmail: 'hi@shop-b.example.com', storeName: 'Shop B' }));
    const { sender, senderIdentityId } = await new TenantConfigAdapter().defaultSender(ChannelType.EMAIL, 'shop-b.example.com');
    expect(findTenantDomain).toHaveBeenCalledWith('shop-b.example.com');
    expect(senderIdentityId).toBe('hi@shop-b.example.com');
    expect(sender.fromAddress).toBe('hi@shop-b.example.com');
    expect(sender.fromName).toBe('Shop B');
    expect(sender.replyTo).toBeUndefined();
  });

  it('signs as the domain\'s brand on the shared address when the domain has no from address', async () => {
    getConfig.mockResolvedValue({ fromEmail: 'a@shop.com', fromName: 'Shop A', replyTo: 'help@shop.com' });
    findTenantDomain.mockResolvedValue(domainRow({ storeName: 'Shop B' }));
    const { sender } = await new TenantConfigAdapter().defaultSender(ChannelType.EMAIL, 'shop-b.example.com');
    expect(sender.fromAddress).toBe('a@shop.com');
    expect(sender.fromName).toBe('Shop B');
    expect(sender.replyTo).toBe('help@shop.com');
    findTenantDomain.mockResolvedValue(domainRow({ storeName: 'Shop B', fromName: 'B Team', replyTo: 'care@shop-b.example.com' }));
    const own = (await new TenantConfigAdapter().defaultSender(ChannelType.EMAIL, 'shop-b.example.com')).sender;
    expect([own.fromAddress, own.fromName, own.replyTo]).toEqual(['a@shop.com', 'B Team', 'care@shop-b.example.com']);
  });

  it('keeps the default identity for mail with no domain', async () => {
    getConfig.mockResolvedValue({ fromEmail: 'a@shop.com', fromName: 'Shop A' });
    findTenantDomain.mockResolvedValue(null);
    expect((await new TenantConfigAdapter().defaultSender(ChannelType.EMAIL, null)).sender.fromName).toBe('Shop A');
  });

  it('moves the unsubscribe link onto the sending brand\'s own domain', async () => {
    getConfig.mockResolvedValue({ unsubscribeBaseUrl: 'https://shop-a.com/u' });
    findTenantDomain.mockResolvedValue(domainRow({ host: 'shop-b.example.com' }));
    expect(await new TenantConfigAdapter().unsubscribeBaseUrl('shop-b.example.com')).toBe('https://shop-b.example.com/u');
    findTenantDomain.mockResolvedValue(null);
    expect(await new TenantConfigAdapter().unsubscribeBaseUrl('unbound.example.com')).toBe('https://shop-a.com/u');
  });

  it('has no unsubscribe base URL unless configured', async () => {
    getConfig.mockResolvedValue({ fromEmail: 'a@shop.com' });
    expect(await new TenantConfigAdapter().unsubscribeBaseUrl()).toBeUndefined();
    getConfig.mockResolvedValue({ unsubscribeBaseUrl: 'https://shop.com/u' });
    expect(await new TenantConfigAdapter().unsubscribeBaseUrl()).toBe('https://shop.com/u');
  });
});
