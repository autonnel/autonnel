import { describe, it, expect, vi } from 'vitest';

// Audit rows are covered by the *.audit tests; here they would only hit the dummy test database.
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: () => undefined,
}));
vi.mock('@/lib/audit/snapshot', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/snapshot')>()),
  auditPagesBefore: async (pageIds: string[]) => ({ pageIds }),
  auditFunnelBefore: async () => ({ name: null, pageIds: [] }),
  auditDomainBefore: async () => ({ host: null, pageIds: [] }),
  recordDomainAudit: async () => undefined,
  recordDomainSettings: async () => undefined,
}));
import { ManageDomainsService, DomainConflictError, DomainReservedError, PrimaryDomainRemovalError } from './manage-domains.service';
import { normalizeHost, InvalidDomainError } from '../domain/domain';

function repo(overrides: Record<string, unknown> = {}) {
  // The first domain of a tenant is promoted to primary, so setPrimary must echo the created row
  // rather than a placeholder — otherwise the happy path asserts on the wrong host.
  let lastCreated = { id: 'd1', tenantId: 'tenant-a', host: '', isPrimary: false };
  return {
    list: async () => [],
    findById: async () => null,
    findByHost: async () => null,
    findByHostAcrossTenants: async () => null,
    create: async (d: { host: string }) => {
      lastCreated = { id: 'd1', tenantId: 'tenant-a', host: d.host, isPrimary: false };
      return lastCreated;
    },
    setPrimary: async () => ({ ...lastCreated, isPrimary: true }),
    delete: async () => {},
    ...overrides,
  } as never;
}

describe('ManageDomainsService.add — host uniqueness', () => {
  it('rejects a host already claimed by ANOTHER tenant', async () => {
    const create = vi.fn();
    const service = new ManageDomainsService(
      repo({ findByHostAcrossTenants: async () => ({ tenantId: 'tenant-b' }), create }),
      () => 'tenant-a',
    );
    await expect(service.add({ host: 'shop.example.com' })).rejects.toThrow(DomainConflictError);
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects a host already claimed by THIS tenant', async () => {
    const create = vi.fn();
    const service = new ManageDomainsService(
      repo({ findByHostAcrossTenants: async () => ({ tenantId: 'tenant-a' }), create }),
      () => 'tenant-a',
    );
    await expect(service.add({ host: 'shop.example.com' })).rejects.toThrow(DomainConflictError);
    expect(create).not.toHaveBeenCalled();
  });

  it('accepts an unclaimed host', async () => {
    const service = new ManageDomainsService(repo(), () => 'tenant-a');
    const created = await service.add({ host: 'new.example.com' });
    expect(created.host).toBe('new.example.com');
  });

  it('maps a persistence-level unique violation to DomainConflictError', async () => {
    const service = new ManageDomainsService(
      repo({
        create: async () => {
          throw Object.assign(new Error('unique'), { code: 'P2002' });
        },
      }),
      () => 'tenant-a',
    );
    await expect(service.add({ host: 'raced.example.com' })).rejects.toThrow(DomainConflictError);
  });

  it('rethrows a non-uniqueness persistence error unchanged', async () => {
    const service = new ManageDomainsService(
      repo({
        create: async () => {
          throw new Error('connection reset');
        },
      }),
      () => 'tenant-a',
    );
    await expect(service.add({ host: 'x.example.com' })).rejects.toThrow('connection reset');
  });
});

describe('ManageDomainsService hooks', () => {
  it('add calls onDomainAdded once on success', async () => {
    const onDomainAdded = vi.fn(async () => {});
    const service = new ManageDomainsService(repo(), () => 'tenant-a', { onDomainAdded });
    await service.add({ host: 'new.example.com' });
    expect(onDomainAdded).toHaveBeenCalledTimes(1);
    expect(onDomainAdded).toHaveBeenCalledWith('new.example.com');
  });

  it('add does not call onDomainAdded on conflict', async () => {
    const onDomainAdded = vi.fn(async () => {});
    const service = new ManageDomainsService(
      repo({ findByHostAcrossTenants: async () => ({ tenantId: 'tenant-a' }) }),
      () => 'tenant-a',
      { onDomainAdded },
    );
    await expect(service.add({ host: 'shop.example.com' })).rejects.toThrow(DomainConflictError);
    expect(onDomainAdded).not.toHaveBeenCalled();
  });

  it('remove calls onDomainRemoved after delete', async () => {
    const order: string[] = [];
    const onDomainRemoved = vi.fn(async () => {
      order.push('hook');
    });
    const service = new ManageDomainsService(
      repo({
        findById: async () => ({ id: 'd1', host: 'shop.com' }),
        delete: async () => {
          order.push('delete');
        },
      }),
      () => 'tenant-a',
      { onDomainRemoved },
    );
    await service.remove('d1');
    expect(order).toEqual(['delete', 'hook']);
    expect(onDomainRemoved).toHaveBeenCalledWith('shop.com');
  });

  it('remove does not call onDomainRemoved when the domain is missing', async () => {
    const onDomainRemoved = vi.fn(async () => {});
    const service = new ManageDomainsService(repo(), () => 'tenant-a', { onDomainRemoved });
    await expect(service.remove('nope')).rejects.toThrow();
    expect(onDomainRemoved).not.toHaveBeenCalled();
  });

  it('add returns the created domain when onDomainAdded throws', async () => {
    const onDomainAdded = vi.fn(async () => {
      throw new Error('cache down');
    });
    const service = new ManageDomainsService(repo(), () => 'tenant-a', { onDomainAdded });
    const created = await service.add({ host: 'new.example.com' });
    expect(created.host).toBe('new.example.com');
    expect(onDomainAdded).toHaveBeenCalledTimes(1);
  });

  it('remove resolves when onDomainRemoved throws', async () => {
    const onDomainRemoved = vi.fn(async () => {
      throw new Error('cache down');
    });
    const service = new ManageDomainsService(repo({ findById: async () => ({ id: 'd1', host: 'a.example.com' }) }), () => 'tenant-a', {
      onDomainRemoved,
    });
    await expect(service.remove('d1')).resolves.toBeUndefined();
    expect(onDomainRemoved).toHaveBeenCalledTimes(1);
  });

  it('setPrimary runs onPrimaryChanged after promoting a non-primary domain', async () => {
    const order: string[] = [];
    const onPrimaryChanged = vi.fn(async () => {
      order.push('hook');
    });
    const service = new ManageDomainsService(
      repo({
        findById: async () => ({ id: 'd2', host: 'b.example.com', isPrimary: false }),
        setPrimary: async () => {
          order.push('setPrimary');
          return { id: 'd2', host: 'b.example.com', isPrimary: true };
        },
      }),
      () => 'tenant-a',
      { onPrimaryChanged },
    );
    expect((await service.setPrimary('d2')).isPrimary).toBe(true);
    expect(order).toEqual(['setPrimary', 'hook']);
  });

  it('setPrimary skips onPrimaryChanged when the domain already is primary', async () => {
    const onPrimaryChanged = vi.fn(async () => {});
    const service = new ManageDomainsService(
      repo({ findById: async () => ({ id: 'd1', host: 'a.example.com', isPrimary: true }) }),
      () => 'tenant-a',
      { onPrimaryChanged },
    );
    await service.setPrimary('d1');
    expect(onPrimaryChanged).not.toHaveBeenCalled();
  });
});

describe('ManageDomainsService guards for multi-brand deployments', () => {
  it('refuses a host that serves the admin (ADMIN_DOMAIN)', async () => {
    const create = vi.fn();
    const service = new ManageDomainsService(repo({ create }), () => 'tenant-a', {}, (h) => h.endsWith('.admin.example.com'));
    await expect(service.add({ host: 'shop.admin.example.com' })).rejects.toThrow(DomainReservedError);
    expect(create).not.toHaveBeenCalled();
    const allowed = new ManageDomainsService(repo(), () => 'tenant-a', {}, (h) => h.endsWith('.admin.example.com'));
    await expect(allowed.add({ host: 'shop.example.com' })).resolves.toMatchObject({ host: 'shop.example.com' });
  });

  it('refuses to remove the primary while other domains exist, but allows removing the last one', async () => {
    const primary = { id: 'd1', tenantId: 't', host: 'a.com', isPrimary: true };
    const other = { id: 'd2', tenantId: 't', host: 'b.com', isPrimary: false };
    const del = vi.fn();
    const two = new ManageDomainsService(repo({ findById: async () => primary, list: async () => [primary, other], delete: del }), () => 't');
    await expect(two.remove('d1')).rejects.toThrow(PrimaryDomainRemovalError);
    expect(del).not.toHaveBeenCalled();
    const one = new ManageDomainsService(repo({ findById: async () => primary, list: async () => [primary], delete: del }), () => 't');
    await one.remove('d1');
    expect(del).toHaveBeenCalledWith('d1');
  });

  it('hands the previous primary to the primary-changed hook', async () => {
    const primary = { id: 'd1', tenantId: 't', host: 'a.com', isPrimary: true };
    const other = { id: 'd2', tenantId: 't', host: 'b.com', isPrimary: false };
    const onPrimaryChanged = vi.fn(async () => {});
    const service = new ManageDomainsService(
      repo({ findById: async () => other, list: async () => [primary, other], setPrimary: async () => ({ ...other, isPrimary: true }) }),
      () => 't',
      { onPrimaryChanged },
    );
    await service.setPrimary('d2');
    expect(onPrimaryChanged).toHaveBeenCalledWith(primary);
  });
});

describe('normalizeHost', () => {
  it('keeps only the hostname of what people paste', () => {
    expect(normalizeHost(' https://Shop.Example.com/landing?x=1 ')).toBe('shop.example.com');
    expect(normalizeHost('shop.example.com/')).toBe('shop.example.com');
    expect(() => normalizeHost('not a host')).toThrow(InvalidDomainError);
  });
});
