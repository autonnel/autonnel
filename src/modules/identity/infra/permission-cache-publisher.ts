import { invalidateAllPermissionCaches } from '@/lib/rbac/cache';
import type { DomainEventPublisherPort } from '../application/ports/outbound';

// Role grants feed the per-user feature cache in lib/rbac; a role edit touches every member of it.
const PERMISSION_EVENTS = new Set(['RoleDefinitionChanged', 'MembershipSuspended']);

export class PermissionCacheEventPublisher implements DomainEventPublisherPort {
  constructor(private readonly next: DomainEventPublisherPort) {}

  async publish(event: { type: string; payload: Record<string, unknown> }): Promise<void> {
    if (PERMISSION_EVENTS.has(event.type)) await invalidateAllPermissionCaches();
    await this.next.publish(event);
  }
}
