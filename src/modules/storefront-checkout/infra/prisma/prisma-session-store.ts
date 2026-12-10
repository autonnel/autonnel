import type { FunnelSession, SessionMarket } from '../../domain/funnel-session';
import type { FunnelSessionStorePort } from '../../application/ports/outbound';
import { CookieSigner } from '../cookie-signer';
import { serializeSession, deserializeSession, type SerializedSession } from '../session-serializer';

interface CheckoutSessionRow {
  data: unknown;
  expiresAt: Date;
}

export interface CheckoutSessionDelegate {
  findUnique(args: { where: { id: string; tenantId: string } }): Promise<CheckoutSessionRow | null>;
  upsert(args: {
    where: { id: string; tenantId: string };
    create: { id: string; tenantId: string; data: SerializedSession; expiresAt: Date };
    update: { data: SerializedSession; expiresAt: Date };
  }): Promise<unknown>;
}

export interface PrismaSessionStoreDeps {
  db: { checkoutSession: CheckoutSessionDelegate };
  tenantId: string;
  cookieSecret: string;
  fallbackMarket: SessionMarket;
  // Sessions written to KV before the move to Postgres; read only when the row is missing.
  legacy?: { load(sessionId: string): Promise<FunnelSession | null> };
  clock?: () => Date;
}

// Postgres, not KV: a cart line written by one request must be visible to the submit a few
// seconds later, and KV reads can return the previous value for up to a minute.
export class PrismaSessionStore implements FunnelSessionStorePort {
  private readonly signer: CookieSigner;
  private readonly now: () => Date;

  constructor(private readonly deps: PrismaSessionStoreDeps) {
    this.signer = new CookieSigner(deps.cookieSecret);
    this.now = deps.clock ?? (() => new Date());
  }

  async load(sessionId: string): Promise<FunnelSession | null> {
    const row = await this.deps.db.checkoutSession.findUnique({ where: { id: sessionId, tenantId: this.deps.tenantId } });
    if (row) {
      if (row.expiresAt.getTime() <= this.now().getTime()) return null;
      return deserializeSession(row.data as SerializedSession, this.deps.fallbackMarket);
    }
    return this.deps.legacy ? this.deps.legacy.load(sessionId) : null;
  }

  async store(session: FunnelSession, ttlSeconds: number): Promise<void> {
    const data = serializeSession(session);
    const expiresAt = new Date(this.now().getTime() + ttlSeconds * 1000);
    await this.deps.db.checkoutSession.upsert({
      where: { id: session.sessionId, tenantId: this.deps.tenantId },
      create: { id: session.sessionId, tenantId: this.deps.tenantId, data, expiresAt },
      update: { data, expiresAt },
    });
  }

  signCookieValue(sessionId: string): Promise<string> {
    return this.signer.sign(sessionId);
  }
  verifyCookieValue(value: string): Promise<string | null> {
    return this.signer.verify(value);
  }
}
