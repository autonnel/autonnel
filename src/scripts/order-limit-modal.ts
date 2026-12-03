import { t } from '@/components/builder/translations';

export const ORDER_LIMIT_CODE = 'ORDER_LIMIT_REACHED';

const BUTTON_BASE = 'font:600 14px/1 system-ui,-apple-system,sans-serif;border-radius:8px;padding:11px 20px;cursor:pointer;';

function safeHttpUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw, window.location.href);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

let dismissActive: ((restoreFocus: boolean) => void) | null = null;
let activeOpener: HTMLElement | null = null;

export function showOrderLimitModal(opts: { message: string; previousOrderUrl: string | null; lang: string }): void {
  const replacing = dismissActive !== null && document.querySelector('[data-autonnel-order-limit]') !== null;
  const previouslyFocused = replacing
    ? activeOpener
    : document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  dismissActive?.(false);
  document.querySelectorAll('[data-autonnel-order-limit]').forEach((el) => el.remove());
  activeOpener = previouslyFocused;
  const targetUrl = safeHttpUrl(opts.previousOrderUrl);

  const overlay = document.createElement('div');
  overlay.setAttribute('data-autonnel-order-limit', '');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'autonnel-order-limit-message');
  overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(15,23,42,0.55);padding:16px;';

  const card = document.createElement('div');
  card.style.cssText = 'background:#fff;border-radius:14px;padding:28px 28px 22px;display:flex;flex-direction:column;gap:20px;box-shadow:0 10px 40px rgba(0,0,0,0.25);max-width:420px;width:100%;';

  const text = document.createElement('div');
  text.style.cssText = 'font:500 15px/1.5 system-ui,-apple-system,sans-serif;color:#0f172a;text-align:center;';
  text.id = 'autonnel-order-limit-message';
  text.textContent = opts.message;

  const actions = document.createElement('div');
  actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;justify-content:center;';

  if (targetUrl) {
    const url = targetUrl;
    const view = document.createElement('button');
    view.type = 'button';
    view.style.cssText = `${BUTTON_BASE}border:0;background:#2563eb;color:#fff;`;
    view.textContent = t(opts.lang, 'orderLimit.viewOrder');
    view.addEventListener('click', () => window.location.assign(url));
    actions.appendChild(view);
  }

  const close = document.createElement('button');
  close.type = 'button';
  close.style.cssText = `${BUTTON_BASE}border:1px solid #cbd5e1;background:#fff;color:#0f172a;`;
  close.textContent = t(opts.lang, 'orderLimit.close');
  const onKeydown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') dismiss();
  };
  const dismiss = (restoreFocus = true) => {
    document.removeEventListener('keydown', onKeydown);
    overlay.remove();
    if (dismissActive === dismiss) dismissActive = null;
    if (restoreFocus) previouslyFocused?.focus();
  };
  close.addEventListener('click', () => dismiss());
  actions.appendChild(close);

  card.appendChild(text);
  card.appendChild(actions);
  overlay.appendChild(card);
  document.body.appendChild(overlay);
  dismissActive = dismiss;
  document.addEventListener('keydown', onKeydown);
  (actions.querySelector('button') as HTMLButtonElement).focus();
}
