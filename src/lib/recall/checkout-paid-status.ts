// A recall ref is a saleRef (order-originated manual recall) or a checkout session id (enrolled on
// submit). A session can hold several sales: one per submit, so a failed card followed by a retry
// leaves a FAILED and a CAPTURED intent. The session counts as paid if ANY of its sales went
// through, and a failed or canceled attempt never voids it: that is exactly the checkout to recover.
const PAID = new Set(['CAPTURED', 'AUTHORIZED', 'PROCESSING']);
const VOIDED = new Set(['CANCELED', 'FAILED']);

export function checkoutPaidStatus(
  ref: string,
  intents: ReadonlyArray<{ saleRef: string; status: string }>,
): { paid: boolean; voided: boolean } {
  if (intents.some((i) => PAID.has(i.status))) return { paid: true, voided: false };
  const sale = intents.find((i) => i.saleRef === ref);
  return { paid: false, voided: !!sale && VOIDED.has(sale.status) };
}
