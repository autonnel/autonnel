import { describe, it, expect, vi } from 'vitest';

const prisma = {
  domain: { deleteMany: vi.fn() },
  pageDomain: { findMany: vi.fn(async () => [{ pageId: 'p1' }]) },
  page: { findMany: vi.fn(async () => [{ id: 'p1' }]) },
};
vi.mock('@/lib/db', () => ({ getBasePrisma: () => prisma }));
vi.mock('../../db', () => ({ getBasePrisma: () => prisma }));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 't1' }));

import { PrismaDomainRepository } from '../domain.repository';
import { PageLockedError } from '@/lib/pages/page-lock';

describe('legacy PrismaDomainRepository.delete', () => {
  it('rejects deleting a domain a locked page is attached to', async () => {
    await expect(new PrismaDomainRepository().delete('d1')).rejects.toBeInstanceOf(PageLockedError);
    expect(prisma.domain.deleteMany).not.toHaveBeenCalled();
    expect(prisma.pageDomain.findMany).toHaveBeenCalledWith({ where: { domainId: 'd1', tenantId: 't1' }, select: { pageId: true } });
  });
});
