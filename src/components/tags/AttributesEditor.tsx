import React from 'react';
import TagInput from '@/components/funnels/TagInput';
import type { Attributes, TagEntity, TagKeyInfo, TagOptionGroup } from '@/lib/tags/filter';

interface Props {
  entity: TagEntity;
  keys: TagKeyInfo[];
  groups: TagOptionGroup[];
  value: Attributes;
  onChange: (next: Attributes) => void;
}

export default function AttributesEditor({ entity, keys, groups, value, onChange }: Props) {
  const labelled = keys.length > 1 || keys.some((k) => !k.isDefault);
  const set = (key: string, values: string[]) => {
    const { [key]: _, ...rest } = value;
    onChange(values.length > 0 ? { ...value, [key]: values } : rest);
  };

  return (
    <div className="flex flex-col gap-2">
      {keys.map((key) => (
        <div key={key.id} className={labelled ? 'grid grid-cols-[120px_minmax(0,1fr)] items-start gap-3' : ''}>
          {labelled && (
            <div className="min-w-0 pt-2">
              <div className="truncate text-[12.5px] text-ds-slate" title={key.name}>{key.name}</div>
              {key.requiredOn.includes(entity) && <div className="text-[11px] text-ds-faint">Required</div>}
            </div>
          )}
          <TagInput
            label={key.name}
            single={!key.multi}
            restricted={!!key.restricted}
            value={value[key.name] ?? []}
            onChange={(values) => set(key.name, values)}
            suggestions={groups.find((g) => g.key === key.name)?.options.map((o) => o.value) ?? []}
            placeholder={key.restricted ? 'Choose a value' : key.multi ? 'Add a tag' : 'Choose or type a value'}
          />
        </div>
      ))}
    </div>
  );
}
