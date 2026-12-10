// The PayPal SDK reports a buyer closing its window through onError ("Detected popup close")
// instead of onCancel when the window closes before PayPal finished loading in it.
const POPUP_CLOSED = /popup close|window (is )?closed/i;

export function isPayPalPopupClosed(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && POPUP_CLOSED.test(message);
}
