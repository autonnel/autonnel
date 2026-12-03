import { Invitation, InvitationStatus } from '../domain/invitation';
import { recordAudit } from '@/lib/audit/record';
import type {
  InvitationRepositoryPort, InvitationListItem, MembershipRepositoryPort, SecretGeneratorPort,
  DomainEventPublisherPort, NotificationPort, ClockPort,
} from './ports/outbound';

export class InvitationService {
  constructor(
    private readonly invitations: InvitationRepositoryPort,
    private readonly memberships: MembershipRepositoryPort,
    private readonly secrets: SecretGeneratorPort,
    private readonly events: DomainEventPublisherPort,
    private readonly notify: NotificationPort,
    private readonly clock: ClockPort,
  ) {}

  async create(input: { email: string; invitedRoleIds: string[] }): Promise<{ id: string; plaintextToken: string }> {
    const plaintextToken = this.secrets.generatePlaintext();
    const tokenHash = await this.secrets.hashSecret(plaintextToken);
    const now = this.clock.now();
    const invitation = Invitation.rehydrate({
      id: crypto.randomUUID(), email: input.email, invitedRoleIds: input.invitedRoleIds,
      status: InvitationStatus.Pending, expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
    });
    await this.invitations.save(invitation, tokenHash);
    await this.notify.sendAccountEmail({ to: input.email, templateKey: 'account.invitation', vars: { token: plaintextToken } });
    await this.events.publish({ type: 'InvitationCreated', payload: { invitationId: invitation.id } });
    recordAudit({
      action: 'invitation.created',
      entityType: 'invitation',
      entityId: invitation.id,
      entityLabel: input.email,
      summary: `Invited ${input.email}`,
      changes: [{ field: 'roleIds', before: null, after: input.invitedRoleIds.join(', ') }],
    });
    return { id: invitation.id, plaintextToken };
  }

  async list(): Promise<InvitationListItem[]> {
    return this.invitations.listByTenant();
  }

  async revoke(id: string): Promise<void> {
    const email = (await this.invitations.listByTenant()).find((i) => i.id === id)?.email ?? null;
    const ok = await this.invitations.revokeById(id);
    if (!ok) throw new Error('Invitation not found or not pending');
    await this.events.publish({ type: 'InvitationRevoked', payload: { invitationId: id } });
    recordAudit({
      action: 'invitation.revoked',
      entityType: 'invitation',
      entityId: id,
      entityLabel: email,
      summary: `Revoked the invitation${email ? ` for ${email}` : ''}`,
    });
  }

  // Returns the roles of the invitation the token actually identifies. The caller must not
  // re-derive roles by e-mail: multiple pending invitations per address are allowed, so an
  // e-mail match can select a different, higher-privilege row than the redeemed token.
  async accept(input: { plaintextToken: string; acceptingUserId: string; acceptingEmail: string }): Promise<{ invitedRoleIds: string[] }> {
    const tokenHash = await this.secrets.hashSecret(input.plaintextToken);
    const found = await this.invitations.findByToken(tokenHash);
    if (!found) throw new Error('Invitation not found');
    found.invitation.accept(input.acceptingEmail, this.clock.now());
    await this.invitations.save(found.invitation, tokenHash);
    await this.events.publish({ type: 'InvitationAccepted', payload: { invitationId: found.invitation.id, userId: input.acceptingUserId } });
    recordAudit({
      action: 'invitation.accepted',
      entityType: 'invitation',
      entityId: found.invitation.id,
      entityLabel: input.acceptingEmail,
      summary: `${input.acceptingEmail} accepted the invitation`,
    });
    return { invitedRoleIds: [...found.invitation.invitedRoleIds] };
  }
}
