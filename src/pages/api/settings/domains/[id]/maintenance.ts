// The enable toggle is plan-gated; message/password stay editable when locked.
import { defineRoute, ApiError } from '@/lib/api/define-route';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { hashMaintenancePassword, MAINTENANCE_PASSWORD_MIN } from '@/lib/auth/password';
import { getPolicyHooks } from '@/lib/plugins/registry';
import { getBasePrisma } from '@/lib/db';
import { withTenantWhere } from '@/lib/repositories/tenant-helpers';
import { createLogger } from '@/lib/logger';
import { recordDomainSettings } from '@/lib/audit/snapshot';
import type { MaintenancePatchResult } from '@/contracts/settings';

const logger = createLogger('DomainMaintenance');

const maintenanceFields = (d: { maintenanceEnabled: boolean; maintenanceMessage: string | null; maintenancePasswordHash: string | null }) => ({
  'maintenance.enabled': d.maintenanceEnabled,
  'maintenance.message': d.maintenanceMessage,
  'maintenance.passwordSet': !!d.maintenancePasswordHash,
  // Redacted by name; listed so a new password shows up even when one was already set.
  'maintenance.password': d.maintenancePasswordHash,
});

export const PATCH = defineRoute(
  'PATCH /api/settings/domains/:id/maintenance',
  { feature: 'SETTINGS_MAINTENANCE' },
  async ({ input, params }): Promise<MaintenancePatchResult> => {
    const id = params.id;
    if (!id) throw new ApiError(400, 'Domain id is required');
    const body = input;
    if (!body || typeof body !== 'object') throw new ApiError(400, 'Invalid request body');

    const prisma = getBasePrisma();
    const domain = await prisma.domain.findFirst({ where: withTenantWhere({ id }) });
    if (!domain) throw new ApiError(404, 'Domain not found');
    const canEdit = await getPolicyHooks().canEditMaintenance({ id: getCurrentTenantId() });

    const data: { maintenanceEnabled?: boolean; maintenanceMessage?: string | null; maintenancePasswordHash?: string | null } = {};

    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') throw new ApiError(400, 'enabled must be a boolean');
      if (!canEdit) throw new ApiError(403, 'Maintenance toggle is read-only on this plan');
      data.maintenanceEnabled = body.enabled;
    }

    if (body.message !== undefined) {
      if (body.message !== null && typeof body.message !== 'string') throw new ApiError(400, 'message must be a string');
      data.maintenanceMessage = body.message?.trim().slice(0, 1000) || null;
    }

    if (body.clearPassword === true) {
      data.maintenancePasswordHash = null;
    } else if (body.password !== undefined && body.password !== '' && body.password !== null) {
      if (typeof body.password !== 'string') throw new ApiError(400, 'password must be a string');
      if (body.password.length < MAINTENANCE_PASSWORD_MIN) {
        throw new ApiError(400, `Password must be at least ${MAINTENANCE_PASSWORD_MIN} characters`);
      }
      data.maintenancePasswordHash = await hashMaintenancePassword(body.password);
    }

    if (Object.keys(data).length === 0) throw new ApiError(400, 'No fields to update');

    const next = await prisma.domain.update({ where: { id: domain.id }, data });
    logger.info('Domain maintenance updated', { host: next.host, enabled: next.maintenanceEnabled, hasPassword: !!next.maintenancePasswordHash });
    await recordDomainSettings(domain.id, maintenanceFields(domain), maintenanceFields(next), domain.host);

    return {
      enabled: next.maintenanceEnabled,
      message: next.maintenanceMessage ?? '',
      hasPassword: !!next.maintenancePasswordHash,
      canEdit,
    };
  },
);
