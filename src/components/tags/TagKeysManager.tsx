import React, { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react';
import { AlertBox, Modal } from '@/components/primitives';
import { Button, Card } from '@/components/primitives/ds';
import { dsFieldClass, dsSelectClass } from '@/components/primitives/field-styles';
import { ApiCallError, apiCall } from '@/lib/api/client';
import type { TagKeyInputDto, TagKeyOverviewDto, TagMoveResultDto } from '@/contracts/tags';
import type { CoreTagEntity, TagEntity, TagTypeInfo } from '@/lib/tags/filter';

const HREF: Record<CoreTagEntity, (id: string) => string> = {
  funnel: (id) => `/funnel/${id}/settings`,
  order: (id) => `/orders/${id}`,
  ad_account: (id) => `/marketing/${id}`,
};
const EMPTY: TagKeyInputDto = { name: '', multi: false, requiredOn: [], appliesTo: ['funnel'], restricted: false };

const messageOf = (err: unknown) => (err instanceof ApiCallError ? err.message : 'Something went wrong. Try again.');

function usage(types: TagTypeInfo[], counts: Record<TagEntity, number>): string {
  const used = types.filter((t) => counts[t.id] > 0).map((t) => `${counts[t.id]} ${t.plural}`);
  return used.length > 0 ? used.join(', ') : 'nothing';
}

function IconButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] text-ds-muted hover:bg-ds-surface2 hover:text-ds-ink disabled:opacity-30"
    >
      {children}
    </button>
  );
}

function KeyForm({ types, initial, isDefault, onSubmit, onCancel }: {
  types: TagTypeInfo[];
  initial: TagKeyInputDto | null;
  isDefault: boolean;
  onSubmit: (input: TagKeyInputDto) => Promise<void>;
  onCancel: () => void;
}) {
  const [form, setForm] = useState<TagKeyInputDto>(initial ?? EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onSubmit({ ...form, requiredOn: form.requiredOn.filter((id) => form.appliesTo.includes(id)) });
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  };
  const check = (label: string, checked: boolean, onChange: (on: boolean) => void, disabled = false, ariaLabel?: string) => (
    <label key={label} className={`flex items-center gap-2 text-[13px] ${disabled ? 'text-ds-faint' : 'text-ds-ink'}`}>
      <input type="checkbox" aria-label={ariaLabel} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
  const toggle = (list: TagEntity[], id: TagEntity, on: boolean) => types.map((t) => t.id).filter((x) => (x === id ? on : list.includes(x)));

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <label className="flex flex-col gap-1.5 text-[12.5px] font-medium text-ds-ink">
        Key name
        <input className={dsFieldClass} value={form.name} maxLength={32} placeholder="Project" onChange={(e) => setForm({ ...form, name: e.target.value })} />
      </label>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-[12.5px] font-medium text-ds-ink">Used on</legend>
        {types.map((t) => {
          const used = form.appliesTo.includes(t.id);
          return (
            <div key={t.id} className="grid grid-cols-[140px_auto] items-center">
              {check(t.label, used, (on) =>
                setForm({ ...form, appliesTo: toggle(form.appliesTo, t.id, on), requiredOn: on ? form.requiredOn : toggle(form.requiredOn, t.id, false) }), isDefault && t.id in HREF)}
              {t.requirable &&
                check('Required', used && form.requiredOn.includes(t.id), (on) => setForm({ ...form, requiredOn: toggle(form.requiredOn, t.id, on) }), !used, `Required on ${t.plural}`)}
            </div>
          );
        })}
      </fieldset>
      <div className="flex flex-col gap-1.5">
        {check('Allow several values', form.multi, (multi) => setForm({ ...form, multi }))}
        <p className="text-[12px] text-ds-faint">
          A key with one value can group Ad Journey, so spend and revenue add up per value. Required is offered on types people create by hand; objects that lack a required value keep working until their tags are edited.
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        {check('Only allow listed values', !!form.restricted, (restricted) => setForm({ ...form, restricted }))}
        <p className="text-[12px] text-ds-faint">
          People pick from the values listed under this key and cannot type new ones, here or through the API. Values already in use stay listed; add or delete values on the key's card.
        </p>
      </div>
      {error && <AlertBox type="error">{error}</AlertBox>}
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy}>{initial ? 'Save key' : 'Create key'}</Button>
      </div>
    </form>
  );
}

function KeyCard({ allTypes, tagKey, others, first, last, act, onEdit, onMove }: {
  allTypes: TagTypeInfo[];
  tagKey: TagKeyOverviewDto;
  others: TagKeyOverviewDto[];
  first: boolean;
  last: boolean;
  act: (run: () => Promise<unknown>) => Promise<boolean>;
  onEdit: () => void;
  onMove: (step: -1 | 1) => void;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [target, setTarget] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [conflicts, setConflicts] = useState<TagMoveResultDto | null>(null);
  const [draft, setDraft] = useState('');
  const types = allTypes.filter((t) => tagKey.appliesTo.includes(t.id));
  const total = Object.fromEntries(allTypes.map(({ id }) => [id, tagKey.values.reduce((n, v) => n + v.counts[id], 0)])) as Record<TagEntity, number>;

  const removeKey = () => {
    if (!confirm(`Delete the key "${tagKey.name}" and its ${tagKey.values.length} values? They are removed from ${usage(allTypes, total)}.`)) return;
    void act(() => apiCall('DELETE /api/settings/tags/:keyId', null, { params: { keyId: tagKey.id } }));
  };
  const removeValue = (id: string, value: string, counts: Record<TagEntity, number>) => {
    if (!confirm(`Delete "${value}"? It is removed from ${usage(allTypes, counts)}.`)) return;
    void act(() => apiCall('DELETE /api/settings/tags/values/:valueId', null, { params: { valueId: id } }));
  };
  const rename = async () => {
    if (!renaming) return;
    const { id, value } = renaming;
    if (await act(() => apiCall('PUT /api/settings/tags/values/:valueId', { value }, { params: { valueId: id } }))) setRenaming(null);
  };
  const addValue = async () => {
    const value = draft.trim();
    if (!value) return;
    if (await act(() => apiCall('POST /api/settings/tags/:keyId/values', { value }, { params: { keyId: tagKey.id } }))) setDraft('');
  };
  const move = () =>
    act(async () => {
      setConflicts(await apiCall('POST /api/settings/tags/values/move', { valueIds: picked, toKeyId: target }));
      setPicked([]);
    });

  const cell = 'border-b border-[#F3F4F6] px-3 py-2 text-[13px] text-ds-ink';
  return (
    <div data-testid={`tag-key-${tagKey.name}`}>
      <Card
        title={tagKey.name}
        subtitle={[
          types.map((t) => t.label).join(', '),
          tagKey.multi ? 'Several values' : 'One value',
          tagKey.restricted ? 'Listed values only' : 'Free text',
        ].join(' · ')}
        actions={
          <>
            {allTypes.filter((t) => tagKey.requiredOn.includes(t.id)).map((t) => (
              <span key={t.id} className="rounded-full border border-ds-line bg-ds-surface2 px-2 py-[3px] text-[11.5px] leading-none text-ds-slate">Required on {t.plural}</span>
            ))}
            <IconButton label={`Move ${tagKey.name} up`} disabled={first} onClick={() => onMove(-1)}><ArrowUp className="h-3.5 w-3.5" /></IconButton>
            <IconButton label={`Move ${tagKey.name} down`} disabled={last} onClick={() => onMove(1)}><ArrowDown className="h-3.5 w-3.5" /></IconButton>
            <IconButton label={`Edit key ${tagKey.name}`} onClick={onEdit}><Pencil className="h-3.5 w-3.5" /></IconButton>
            {!tagKey.isDefault && <IconButton label={`Delete key ${tagKey.name}`} onClick={removeKey}><Trash2 className="h-3.5 w-3.5" /></IconButton>}
          </>
        }
      >
        {tagKey.isDefault && <p className="mb-3 text-[12.5px] text-ds-muted">The default key. Tags added without a key land here.</p>}
        {conflicts && (
          <AlertBox type={conflicts.conflicts.length > 0 ? 'warning' : 'success'} className="mb-3">
            Moved {conflicts.moved}.
            {conflicts.conflicts.length > 0 && (
              <>
                {' '}These were left as they were, because they already hold another value there or are not a type the key is used on:
                <ul className="mt-1 max-h-48 list-disc overflow-auto pl-5">
                  {conflicts.conflicts.map((c) => (
                    <li key={`${c.id}:${c.value}`}>
                      {c.entity in HREF ? <a className="underline" href={HREF[c.entity as CoreTagEntity](c.id)}>{c.label}</a> : c.label} ({c.value})
                    </li>
                  ))}
                </ul>
              </>
            )}
          </AlertBox>
        )}
        <div className="mb-3 flex max-w-[360px] items-center gap-2">
          <input
            aria-label={`New value for ${tagKey.name}`}
            className={`${dsFieldClass} h-8 min-w-0 flex-1`}
            value={draft}
            maxLength={32}
            placeholder="Add a value"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void addValue();
              }
            }}
          />
          <Button className="shrink-0 whitespace-nowrap" disabled={!draft.trim()} onClick={() => void addValue()}>Add value</Button>
        </div>
        {tagKey.values.length === 0 ? (
          <p className="text-[13px] text-ds-muted">
            {tagKey.restricted ? 'No values yet. People cannot tag anything with this key until you add some.' : 'No values yet. Add some here, or they are created when someone uses the key.'}
          </p>
        ) : (
          <>
            {picked.length > 0 && others.length > 0 && (
              <div className="mb-2 flex flex-wrap items-center gap-2 text-[13px]">
                <span className="text-ds-ink">{picked.length} selected</span>
                <select aria-label="Move to key" className={`${dsSelectClass} h-8 w-[200px]`} value={target} onChange={(e) => setTarget(e.target.value)}>
                  <option value="">Move to key...</option>
                  {others.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
                </select>
                <Button disabled={!target} onClick={() => void move()}>Move</Button>
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full border-collapse">
                <thead>
                  <tr className="text-left text-[11.5px] font-medium uppercase tracking-[0.02em] text-ds-muted">
                    <th className="w-8 px-3 py-2" />
                    <th className="px-3 py-2 font-medium">Value</th>
                    {types.map((t) => <th key={t.id} className="px-3 py-2 text-right font-medium">{t.label}</th>)}
                    <th className="w-20 px-3 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {tagKey.values.map((v) => (
                    <tr key={v.id}>
                      <td className={cell}>
                        <input
                          type="checkbox"
                          aria-label={`Select ${v.value}`}
                          checked={picked.includes(v.id)}
                          onChange={() => setPicked((p) => (p.includes(v.id) ? p.filter((id) => id !== v.id) : [...p, v.id]))}
                        />
                      </td>
                      <td className={cell}>
                        {renaming?.id === v.id ? (
                          <input
                            autoFocus
                            aria-label={`New name for ${v.value}`}
                            className={`${dsFieldClass} h-7`}
                            value={renaming.value}
                            maxLength={32}
                            onChange={(e) => setRenaming({ id: v.id, value: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void rename();
                              if (e.key === 'Escape') setRenaming(null);
                            }}
                          />
                        ) : v.value}
                      </td>
                      {types.map((t) => <td key={t.id} className={`${cell} tabular text-right font-ds-mono`}>{v.counts[t.id]}</td>)}
                      <td className={`${cell} whitespace-nowrap text-right`}>
                        <IconButton label={`Rename ${v.value}`} onClick={() => setRenaming({ id: v.id, value: v.value })}><Pencil className="h-3.5 w-3.5" /></IconButton>
                        <IconButton label={`Delete ${v.value}`} onClick={() => removeValue(v.id, v.value, v.counts)}><Trash2 className="h-3.5 w-3.5" /></IconButton>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}

export default function TagKeysManager() {
  const [keys, setKeys] = useState<TagKeyOverviewDto[] | null>(null);
  const [types, setTypes] = useState<TagTypeInfo[]>([]);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<TagKeyOverviewDto | 'new' | null>(null);

  const load = useCallback(async () => {
    try {
      const loaded = await apiCall('GET /api/settings/tags', null);
      setTypes(loaded.types);
      setKeys(loaded.keys);
    } catch (err) {
      setError(messageOf(err));
    }
  }, []);
  useEffect(() => void load(), [load]);

  const act = async (run: () => Promise<unknown>): Promise<boolean> => {
    setError('');
    try {
      await run();
      await load();
      return true;
    } catch (err) {
      setError(messageOf(err));
      return false;
    }
  };
  const submitKey = async (form: TagKeyInputDto) => {
    // The server keeps types of a plugin that is not installed now; sent back, it would refuse them.
    const input = { ...form, appliesTo: form.appliesTo.filter((id) => types.some((t) => t.id === id)) };
    if (editing === 'new') await apiCall('POST /api/settings/tags', input);
    else if (editing) await apiCall('PUT /api/settings/tags/:keyId', input, { params: { keyId: editing.id } });
    setEditing(null);
    await load();
  };
  const reorder = (index: number, step: -1 | 1) => {
    const order = keys!.map((k) => k.id);
    [order[index], order[index + step]] = [order[index + step], order[index]];
    void act(() => apiCall('PUT /api/settings/tags', { order }));
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-start justify-between gap-4">
        <p className="max-w-[640px] text-[13px] text-ds-muted">
          Keys group tags, for example Project or Owner. Only people with this permission create keys; everyone else picks a key and fills in a value on a funnel, an order, an ad account or an object of a plugin.
        </p>
        <Button variant="primary" leftIcon={<Plus className="h-3.5 w-3.5" />} onClick={() => setEditing('new')}>New key</Button>
      </div>
      {error && <AlertBox type="error">{error}</AlertBox>}
      {keys?.map((key, i) => (
        <KeyCard
          key={key.id}
          allTypes={types}
          tagKey={key}
          others={keys.filter((k) => k.id !== key.id)}
          first={i === 0}
          last={i === keys.length - 1}
          act={act}
          onEdit={() => setEditing(key)}
          onMove={(step) => reorder(i, step)}
        />
      ))}
      {!keys && !error && <p className="text-[13px] text-ds-muted">Loading...</p>}
      <Modal isOpen={editing !== null} onClose={() => setEditing(null)} title={editing === 'new' ? 'New tag key' : 'Edit tag key'}>
        {editing && (
          <KeyForm
            types={types}
            initial={editing === 'new' ? null : { name: editing.name, multi: editing.multi, requiredOn: editing.requiredOn, appliesTo: editing.appliesTo, restricted: !!editing.restricted }}
            isDefault={editing !== 'new' && editing.isDefault}
            onSubmit={submitKey}
            onCancel={() => setEditing(null)}
          />
        )}
      </Modal>
    </div>
  );
}
