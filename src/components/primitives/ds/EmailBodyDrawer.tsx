import * as React from 'react';
import Drawer from './Drawer';
import { apiCall } from '@/lib/api/client';
import type { OrderEmailBodyDto } from '@/contracts/orders';

type State =
  | { kind: 'closed' }
  | { kind: 'loading'; id: string }
  | { kind: 'error'; id: string; message: string }
  | { kind: 'ready'; id: string; email: OrderEmailBodyDto };

// Opens for any element carrying data-email-body-id; the body is fetched on demand.
const EmailBodyDrawer: React.FC = () => {
  const [state, setState] = React.useState<State>({ kind: 'closed' });
  const requested = React.useRef<string | null>(null);

  const load = React.useCallback(async (id: string) => {
    requested.current = id;
    setState({ kind: 'loading', id });
    try {
      const email = await apiCall('GET /api/order/emails/:id', null, { params: { id } });
      if (requested.current === id) setState({ kind: 'ready', id, email });
    } catch (err) {
      if (requested.current !== id) return;
      setState({ kind: 'error', id, message: err instanceof Error ? err.message : 'Failed to load email.' });
    }
  }, []);

  React.useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const trigger = (e.target as Element | null)?.closest<HTMLElement>('[data-email-body-id]');
      const id = trigger?.dataset.emailBodyId;
      if (!id) return;
      e.preventDefault();
      void load(id);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [load]);

  const close = () => {
    requested.current = null;
    setState({ kind: 'closed' });
  };

  const email = state.kind === 'ready' ? state.email : null;
  const subtitle = email
    ? `To ${email.recipient}${email.senderHost ? ` · from ${email.senderHost}` : ''} · ${email.status}`
    : '';

  return (
    <Drawer
      open={state.kind !== 'closed'}
      onClose={close}
      title={email?.subject || 'Email'}
      subtitle={subtitle}
      widthClass="w-full lg:w-[720px]"
    >
      <div className="p-4" data-testid="email-body-drawer">
        {state.kind === 'loading' && <div className="text-[13px] text-ds-muted">Loading…</div>}
        {state.kind === 'error' && <div className="text-[13px] text-ds-bad">{state.message}</div>}
        {email && <EmailBody email={email} />}
      </div>
    </Drawer>
  );
};

const EmailBody: React.FC<{ email: OrderEmailBodyDto }> = ({ email }) => {
  if (email.html) {
    return (
      <iframe
        srcDoc={email.html}
        sandbox=""
        className="w-full min-h-[70vh] bg-white border border-ds-line rounded-[8px]"
        title={`Email body for ${email.subject ?? email.templateKey}`}
      />
    );
  }
  if (email.text) {
    return (
      <pre className="whitespace-pre-wrap break-words text-[12.5px] text-ds-ink bg-ds-surface2 border border-ds-line rounded-[8px] p-3">
        {email.text}
      </pre>
    );
  }
  return (
    <div className="text-[13px] text-ds-muted">
      This email has not been rendered yet, so there is no content to show.
    </div>
  );
};

export default EmailBodyDrawer;
