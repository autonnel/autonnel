import * as React from 'react';
import CreatePageModal from './page-create/CreatePageModal';

export default function CreatePageButton({ disabledReason }: { disabledReason?: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={Boolean(disabledReason)}
        title={disabledReason}
        className="inline-flex items-center justify-center font-medium rounded-[7px] h-8 px-3 text-[13px] gap-2 bg-ds-ink border border-ds-ink text-ds-card hover:bg-[#1F2937] disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-ds-ink"
      >
        + Create page
      </button>
      {open && !disabledReason && (
        <CreatePageModal
          onClose={() => setOpen(false)}
          onCreated={() => setOpen(false)}
        />
      )}
    </>
  );
}
