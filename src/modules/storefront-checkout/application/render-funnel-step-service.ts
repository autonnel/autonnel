import { AttributionSnapshot } from '../domain/value-objects/attribution-snapshot';
import { FunnelSnapshotRef, StepSlug } from '../domain/value-objects/funnel-snapshot-ref';
import { FunnelSession, type SessionMarket } from '../domain/funnel-session';
import type { AttributionReaderPort, FunnelSessionStorePort, FunnelSnapshotReaderPort } from './ports/outbound';
import type { FunnelHttpPort, RenderStepResult } from './ports/inbound';

export interface RenderFunnelStepDeps {
  snapshots: FunnelSnapshotReaderPort;
  sessions: FunnelSessionStorePort;
  attribution: AttributionReaderPort;
  newSessionId: () => string;
  tenantId: string;
  // Throws for a currency the checkout cannot sell in, which fails the session start.
  resolveMarket: (currency: string | null) => Promise<SessionMarket>;
  ttlSeconds: number;
}

export class RenderFunnelStepService implements FunnelHttpPort {
  constructor(private readonly deps: RenderFunnelStepDeps) {}

  async renderStep(stepSlug: string, host: string, sessionCookie: string | null): Promise<RenderStepResult> {
    const snapshot = await this.deps.snapshots.loadByStepSlug(stepSlug, host);
    if (!snapshot) throw new Error(`Funnel step not found: ${stepSlug}`);

    let session: FunnelSession | null = null;
    if (sessionCookie) {
      const sessionId = await this.deps.sessions.verifyCookieValue(sessionCookie);
      if (sessionId) session = await this.deps.sessions.load(sessionId);
    }
    if (!session) {
      const sessionId = this.deps.newSessionId();
      const attr = await this.deps.attribution.read(sessionId);
      const market = await this.deps.resolveMarket(snapshot.pageCurrencyByStep[stepSlug] ?? null);
      session = FunnelSession.start({
        sessionId,
        tenantId: this.deps.tenantId,
        snapshotRef: FunnelSnapshotRef.of(snapshot.funnelId, snapshot.version),
        stepSlugs: snapshot.stepSlugs.map((s) => StepSlug.of(s)),
        attribution: attr ? AttributionSnapshot.create({ ...attr, sessionId }) : AttributionSnapshot.empty(sessionId),
        entryStep: StepSlug.of(stepSlug),
        market,
      });
      await this.deps.sessions.store(session, this.deps.ttlSeconds);
    } else {
      session.moveTo(StepSlug.of(stepSlug));
      await this.deps.sessions.store(session, this.deps.ttlSeconds);
    }

    return {
      html: snapshot.pageHtmlByStep[stepSlug],
      funnelId: snapshot.funnelId,
      version: snapshot.version,
      currentStep: stepSlug,
    };
  }
}
