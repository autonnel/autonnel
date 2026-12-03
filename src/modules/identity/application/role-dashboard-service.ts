import { RolePolicy } from '../domain/role-policy';
import { diffFields, recordAudit } from '@/lib/audit/record';
import type { IdentityDashboardPort, RoleView } from './ports/inbound';
import type { RoleRepositoryPort, FeatureCatalogPort, DomainEventPublisherPort } from './ports/outbound';

export class RoleDashboardService implements IdentityDashboardPort {
  constructor(
    private readonly roles: RoleRepositoryPort,
    private readonly catalog: FeatureCatalogPort,
    private readonly events: DomainEventPublisherPort,
  ) {}

  async listRoles(): Promise<RoleView[]> {
    const all = await this.roles.listByTenant();
    return all.map(toView);
  }

  async findRole(roleId: string): Promise<RoleView | null> {
    const role = await this.roles.findById(roleId);
    return role ? toView(role) : null;
  }

  async createRole(input: { name: string; description?: string | null; grants?: string[] }): Promise<RoleView> {
    const role = RolePolicy.create({
      id: crypto.randomUUID(),
      name: input.name,
      description: input.description ?? null,
      isSystem: false,
      grants: [],
    });
    role.setGrants(input.grants ?? [], this.catalog.allKeys());
    await this.roles.save(role);
    await this.events.publish({ type: 'RoleDefinitionChanged', payload: { roleId: role.id } });
    recordAudit({
      ...roleEntity(role),
      action: 'role.created',
      summary: `Created role ${role.name}`,
      changes: [
        { field: 'name', before: null, after: role.name },
        { field: 'description', before: null, after: role.description },
        ...grantChanges([], grantList(role)),
      ],
    });
    return toView(role);
  }

  async updateRole(roleId: string, input: { name?: string; description?: string | null }): Promise<RoleView> {
    const role = await this.roles.findById(roleId);
    if (!role) throw new Error('Role not found');
    const before = { name: role.name, description: role.description };
    if (input.name !== undefined) role.rename(input.name);
    if (input.description !== undefined) role.setDescription(input.description);
    await this.roles.save(role);
    await this.events.publish({ type: 'RoleDefinitionChanged', payload: { roleId } });
    const changes = diffFields(before, { name: role.name, description: role.description });
    if (changes.length > 0) recordAudit({ ...roleEntity(role), action: 'role.updated', summary: `Changed role ${role.name}`, changes });
    return toView(role);
  }

  async updateRoleGrants(roleId: string, grants: string[]): Promise<RoleView> {
    const role = await this.roles.findById(roleId);
    if (!role) throw new Error('Role not found');
    const before = grantList(role);
    role.setGrants(grants, this.catalog.allKeys()); // throws for system roles
    await this.roles.save(role);
    await this.events.publish({ type: 'RoleDefinitionChanged', payload: { roleId } });
    recordGrantChange(role, before);
    return toView(role);
  }

  async setRoleFeatures(roleId: string, featureIds: string[]): Promise<RoleView> {
    const role = await this.roles.findById(roleId);
    if (!role) throw new Error('Role not found');
    const before = grantList(role);
    role.setFeatureGrants(featureIds, this.catalog.allKeys());
    await this.roles.save(role);
    await this.events.publish({ type: 'RoleDefinitionChanged', payload: { roleId } });
    recordGrantChange(role, before);
    return toView(role);
  }

  async deleteRole(roleId: string): Promise<void> {
    const role = await this.roles.findById(roleId);
    if (!role) throw new Error('Role not found');
    if (role.isSystem) throw new Error('Cannot delete a system role');
    await this.roles.delete(roleId);
    await this.events.publish({ type: 'RoleDefinitionChanged', payload: { roleId } });
    recordAudit({ ...roleEntity(role), action: 'role.deleted', summary: `Deleted role ${role.name}` });
  }
}

function toView(role: RolePolicy): RoleView {
  return {
    id: role.id,
    name: role.name,
    description: role.description,
    isSystem: role.isSystem,
    grants: role.grants().map(String),
  };
}

const roleEntity = (role: RolePolicy) => ({ entityType: 'role', entityId: role.id, entityLabel: role.name });
const grantList = (role: RolePolicy) => role.grants().map(String);

function grantChanges(before: string[], after: string[]) {
  const added = after.filter((g) => !before.includes(g)).sort();
  const removed = before.filter((g) => !after.includes(g)).sort();
  return [
    ...added.map((g) => ({ field: `grants.${g}`, before: false, after: true })),
    ...removed.map((g) => ({ field: `grants.${g}`, before: true, after: false })),
  ];
}

function recordGrantChange(role: RolePolicy, before: string[]): void {
  const after = grantList(role);
  const changes = grantChanges(before, after);
  if (changes.length === 0) return;
  const added = changes.filter((c) => c.after).map((c) => c.field.slice('grants.'.length));
  const removed = changes.filter((c) => !c.after).map((c) => c.field.slice('grants.'.length));
  const parts = [added.length ? `added ${added.join(', ')}` : '', removed.length ? `removed ${removed.join(', ')}` : ''].filter(Boolean);
  recordAudit({ ...roleEntity(role), action: 'role.grants_changed', summary: `Changed permissions of role ${role.name}: ${parts.join('; ')}`, changes });
}
