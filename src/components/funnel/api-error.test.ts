import { describe, it, expect } from 'vitest';
import { apiErrorMessage } from './api-error';

describe('apiErrorMessage', () => {
  it('prefers the server detail verbatim', () => {
    const body = { error: 'Add funnel step failed', detail: 'Step "UP A" must be on every domain of checkout "CO B"; missing: b.localhost' };
    expect(apiErrorMessage(body, 'x')).toBe(body.detail);
  });

  it('falls back to error, then to the fallback', () => {
    expect(apiErrorMessage({ error: 'Nope' }, 'x')).toBe('Nope');
    expect(apiErrorMessage({}, 'x')).toBe('x');
    expect(apiErrorMessage(null, 'x')).toBe('x');
  });
});
