import React from 'react';
import { FormInput } from '../primitives';

export interface S3StorageFieldValues {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  keyPrefix: string;
}

export const KEEP_SECRET_SENTINEL = '****';

export const EMPTY_S3_FIELDS: S3StorageFieldValues = {
  endpoint: '', region: 'auto', bucket: '', accessKeyId: '', secretAccessKey: '', keyPrefix: '',
};

interface S3StorageFieldsProps {
  value: S3StorageFieldValues;
  onChange: (next: S3StorageFieldValues) => void;
  /** A secret is already stored; a blank secret field keeps it. */
  hasStoredSecret: boolean;
  /** Rendered between the secret and the key prefix (e.g. the global static domain field). */
  beforeKeyPrefix?: React.ReactNode;
}

export default function S3StorageFields({ value, onChange, hasStoredSecret, beforeKeyPrefix }: S3StorageFieldsProps) {
  const set = (key: keyof S3StorageFieldValues) => (e: React.ChangeEvent<HTMLInputElement>) =>
    onChange({ ...value, [key]: e.target.value });
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <FormInput label="Endpoint" value={value.endpoint} onChange={set('endpoint')} placeholder="https://s3.amazonaws.com" />
      <FormInput label="Region" value={value.region} onChange={set('region')} placeholder="auto" />
      <FormInput label="Bucket" value={value.bucket} onChange={set('bucket')} placeholder="my-bucket" />
      <FormInput label="Access Key ID" value={value.accessKeyId} onChange={set('accessKeyId')} placeholder="AKIA..." />
      <FormInput label="Secret Access Key" type="password" value={value.secretAccessKey} onChange={set('secretAccessKey')} placeholder={hasStoredSecret ? 'Leave blank to keep' : 'Enter secret key'} />
      {beforeKeyPrefix}
      <FormInput
        label="Key Prefix (advanced, optional)"
        value={value.keyPrefix}
        onChange={set('keyPrefix')}
        placeholder=""
        hint="Optional prefix prepended to every uploaded object key. Leave empty unless you share a bucket across multiple installations."
      />
    </div>
  );
}
