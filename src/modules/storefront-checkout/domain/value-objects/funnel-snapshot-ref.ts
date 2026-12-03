export class StepSlug {
  private constructor(readonly value: string) {}
  static of(raw: string): StepSlug {
    const v = raw.trim();
    if (!/^[a-z0-9][a-z0-9-]*$/.test(v)) throw new Error(`Invalid StepSlug: ${raw}`);
    return new StepSlug(v);
  }
}

const STANDALONE_PREFIX = 'standalone:';

export class FunnelSnapshotRef {
  private constructor(readonly funnelId: string, readonly version: number) {}

  // A checkout page outside every funnel; it never names a real funnel in orders or attribution.
  static standalone(pageId: string): FunnelSnapshotRef {
    return FunnelSnapshotRef.of(`${STANDALONE_PREFIX}${pageId}`, 1);
  }

  static standaloneId(pageId: string): string {
    return `${STANDALONE_PREFIX}${pageId}`;
  }

  get attributedFunnelId(): string | null {
    return this.funnelId.startsWith(STANDALONE_PREFIX) ? null : this.funnelId;
  }

  static of(funnelId: string, version: number): FunnelSnapshotRef {
    if (!funnelId) throw new Error('FunnelSnapshotRef requires a funnelId');
    if (!Number.isInteger(version) || version < 1) throw new Error('FunnelSnapshotRef version must be a positive integer');
    return new FunnelSnapshotRef(funnelId, version);
  }
  equals(other: FunnelSnapshotRef): boolean {
    return this.funnelId === other.funnelId && this.version === other.version;
  }
}
