import type { RawActivityEvent } from '../../domain/activity-event';

export interface ActivityIngestPort {
  recordActivity(input: { events: RawActivityEvent[]; country?: string | null; asn?: number | null }): Promise<{ stored: number }>;
}
