import type { Domain } from '@prisma/client';
import { getBasePrisma, requestMemo } from '../db';
import { withTenantWhere } from '../repositories/tenant-helpers';

export function hostFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

// Same source as the middleware's admin/storefront split: the Host header, else the request URL.
export function requestHost(request: Request): string {
  return (request.headers.get('host') ?? new URL(request.url).host).toLowerCase().replace(/:\d+$/, '');
}

// Tenant-scoped on purpose: a host bound to another tenant must never lend its sender identity.
export async function findTenantDomain(host: string | null | undefined): Promise<Domain | null> {
  const normalized = host?.trim().toLowerCase().replace(/:\d+$/, '');
  if (!normalized) return null;
  const where = withTenantWhere({ host: normalized });
  return requestMemo(`domain:${where.tenantId}:${normalized}`, () => getBasePrisma().domain.findFirst({ where }));
}
