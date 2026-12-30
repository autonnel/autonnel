export class IllegalPaymentTransitionError extends Error {
  constructor(from: string, to: string) {
    super(`Illegal PaymentIntent transition ${from} -> ${to}`);
    this.name = 'IllegalPaymentTransitionError';
  }
}

export class IntentNotCapturedError extends Error {
  constructor(intentId: string) {
    super(`Refund requires a CAPTURED PaymentIntent: ${intentId}`);
    this.name = 'IntentNotCapturedError';
  }
}

export class RefundRetryMismatchError extends Error {
  constructor() {
    super('The refundable amount changed since this refund failed. Reload the page and try again.');
    this.name = 'RefundRetryMismatchError';
  }
}

export class RefundExceedsCapturedError extends Error {
  constructor() {
    super('Summed refunds would exceed the captured total');
    this.name = 'RefundExceedsCapturedError';
  }
}

// The provider created a charge record but took no money.
export class CaptureDeclinedError extends Error {
  constructor(detail: string) {
    super(`Payment declined: ${detail}`);
    this.name = 'CaptureDeclinedError';
  }
}

// The provider holds the payment (e.g. for review); it may still complete or be declined.
export class CapturePendingError extends Error {
  constructor(detail: string) {
    super(`Payment pending: ${detail}`);
    this.name = 'CapturePendingError';
  }
}
