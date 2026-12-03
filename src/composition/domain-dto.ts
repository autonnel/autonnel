import { maskSecretKey } from '@/lib/s3';
import type { Domain } from '@/modules/site-config/domain/domain';
import type { DomainDto, DomainStorageDto } from '@/contracts/site-config';

export function toMaskedStorage(storage: unknown): DomainStorageDto | null {
  if (!storage || typeof storage !== 'object') return null;
  const s = storage as Partial<DomainStorageDto>;
  return {
    endpoint: s.endpoint ?? '',
    region: s.region ?? 'auto',
    bucket: s.bucket ?? '',
    accessKeyId: s.accessKeyId ?? '',
    secretAccessKey: s.secretAccessKey ? maskSecretKey(s.secretAccessKey) : '',
    keyPrefix: s.keyPrefix ?? '',
  };
}

export function toDomainDto(d: Domain): DomainDto {
  return {
    id: d.id,
    domain: d.host,
    isPrimary: d.isPrimary,
    ...d.identity,
    staticSubdomain: d.staticSubdomain,
    storage: toMaskedStorage(d.storage),
  };
}
