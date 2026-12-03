import React, { useState } from 'react';
import { apiCall } from '@/lib/api/client';
import type { PersonalMemoryWire } from '@/contracts/pages';
import CoreMemoryEditor from '../settings/CoreMemoryEditor';

export default function PersonalMemoryPanel({ initial }: { initial: PersonalMemoryWire }) {
  const [data, setData] = useState(initial);
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h2 className="text-[14px] font-semibold text-ds-ink">Assistant memory</h2>
        <p className="mt-1 text-[12.5px] text-ds-muted">
          How you like to work: what you look at first, the figures you care about, how you want answers. Only your
          assistant reads this, including your watch checks and goal reviews. The assistant updates it when you tell it
          to remember or forget something.
        </p>
      </div>
      <CoreMemoryEditor
        label="Your memory"
        help="Plain text. Keep it short; it is read on every turn."
        text={data.memory.text}
        limit={data.limit}
        revisions={data.revisions}
        onSave={async (text) => setData(await apiCall('PUT /api/account/memory', { text }))}
        onRestore={async (id) => setData(await apiCall('PUT /api/account/memory', { restore: id }))}
      />
    </div>
  );
}
