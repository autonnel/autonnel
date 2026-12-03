import { getConfig } from '@/lib/config/get-config';
import { findTenantDomain } from '@/lib/branding/domain-identity';
import { findSenderDomain, resolveEmailTransport } from '@/lib/email/domain-transport';
import { SenderIdentity, type ChannelType } from '../domain/value-objects';
import type { TenantConfigPort, ResolvedSender } from '../application/ports/outbound';

export class TenantConfigAdapter implements TenantConfigPort {
  async channelProviders(_channel: ChannelType, host?: string | null): Promise<{ primary: string; fallback?: string }> {
    const transport = await resolveEmailTransport(await findSenderDomain(host));
    const primary = transport?.slug ?? 'resend';
    return transport?.fallbackSlug ? { primary, fallback: transport.fallbackSlug } : { primary };
  }

  async defaultSender(_channel: ChannelType, host?: string | null): Promise<ResolvedSender> {
    const domain = await findSenderDomain(host);
    // A domain with its own from address sends as a whole identity: mixing in the tenant-wide
    // reply-to would point replies at another brand's mailbox.
    if (domain?.fromEmail) {
      return {
        senderIdentityId: domain.fromEmail,
        sender: SenderIdentity.of({
          fromAddress: domain.fromEmail,
          fromName: domain.fromName ?? domain.storeName ?? domain.host,
          replyTo: domain.replyTo ?? undefined,
          verified: true,
        }),
      };
    }
    const fallback = (await resolveEmailTransport(null))?.sender;
    const fromAddress = fallback?.fromEmail;
    if (!fromAddress) throw new Error(domain ? `no from email set for ${domain.host}` : 'no from email configured');
    return {
      senderIdentityId: fromAddress,
      // OSS assumes the from-address is DKIM/SPF-verified by the tenant; SaaS verifies out-of-band.
      // A domain without its own address still signs as its brand (name, reply-to) on the shared address.
      sender: SenderIdentity.of({
        fromAddress,
        fromName: domain?.fromName ?? domain?.storeName ?? fallback.fromName ?? domain?.host,
        replyTo: domain?.replyTo ?? fallback.replyTo,
        verified: true,
      }),
    };
  }

  // The configured path is served by every bound domain, so a brand's mail links to its own host
  // rather than exposing the domain the base URL was written with.
  async unsubscribeBaseUrl(host?: string | null): Promise<string | undefined> {
    const cfg = ((await getConfig('email.config')) as { unsubscribeBaseUrl?: string }) ?? {};
    const base = cfg.unsubscribeBaseUrl?.trim();
    if (!base) return undefined;
    const domain = await findTenantDomain(host);
    if (!domain) return base;
    try {
      const url = new URL(base);
      url.host = domain.host;
      return url.toString().replace(/\/$/, '');
    } catch {
      return base;
    }
  }
}
