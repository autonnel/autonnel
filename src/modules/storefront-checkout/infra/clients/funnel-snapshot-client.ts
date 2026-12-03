import type { FunnelSnapshotReaderPort, FunnelStepSnapshot } from '../../application/ports/outbound';

export interface PublicationReadPort {
  resolveByStepSlug(stepSlug: string, host: string): Promise<FunnelStepSnapshot | null>;
  resolvePinned(funnelId: string, version: number): Promise<FunnelStepSnapshot | null>;
  resolveStandalone(stepSlug: string, host: string): Promise<FunnelStepSnapshot | null>;
}

export class FunnelSnapshotClient implements FunnelSnapshotReaderPort {
  constructor(private readonly publications: PublicationReadPort) {}
  loadByStepSlug(stepSlug: string, host: string): Promise<FunnelStepSnapshot | null> {
    return this.publications.resolveByStepSlug(stepSlug, host);
  }
  loadPinned(funnelId: string, version: number): Promise<FunnelStepSnapshot | null> {
    return this.publications.resolvePinned(funnelId, version);
  }
  loadStandalone(stepSlug: string, host: string): Promise<FunnelStepSnapshot | null> {
    return this.publications.resolveStandalone(stepSlug, host);
  }
}
