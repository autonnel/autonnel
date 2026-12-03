export type SyncOrderStatus = 'PENDING' | 'PAID' | 'PARTIALLY_REFUNDED' | 'REFUNDED' | 'CANCELLED';

// autonnel order status -> sync contract status. Fulfilment progress (SHIPPED, DELIVERED) is
// reported as PAID. autonnel has no cancelled state today; CANCELED is mapped for when it does.
const STATUS_MAP: Record<string, SyncOrderStatus> = {
  PENDING: 'PENDING',
  PAID: 'PAID',
  SHIPPED: 'PAID',
  DELIVERED: 'PAID',
  PARTIALLY_REFUNDED: 'PARTIALLY_REFUNDED',
  REFUNDED: 'REFUNDED',
  CANCELED: 'CANCELLED',
  CANCELLED: 'CANCELLED',
};

// Unknown statuses fail the page rather than silently becoming PENDING, which the consumer
// would drop as an unpaid order.
export function syncOrderStatus(status: string): SyncOrderStatus {
  const mapped = STATUS_MAP[status];
  if (!mapped) throw new Error(`sync: unmapped order status "${status}"`);
  return mapped;
}
