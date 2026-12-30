import { describe, expect, it } from 'vitest';
import { latestErrorBySale, summarizePaymentError } from './checkout-facts';

const MIN = 60_000;
const start = (saleRef: string, min: number, visitorId = 'v') => ({ saleRef, visitorId, at: min * MIN });
const error = (message: string, min: number, visitorId = 'v') => ({ message, visitorId, at: min * MIN });
const assign = (starts: ReturnType<typeof start>[], errors: ReturnType<typeof error>[]) =>
  Object.fromEntries([...latestErrorBySale(starts, errors)].map(([ref, e]) => [ref, e.message]));

describe('summarizePaymentError', () => {
  it('keeps plain messages', () => {
    expect(summarizePaymentError('Address requires line1')).toBe('Address requires line1');
    expect(summarizePaymentError('COD_POSTAL_MISMATCH')).toBe('COD_POSTAL_MISMATCH');
  });
  it('finds the PayPal issue in a cut-off response', () => {
    const raw = JSON.stringify({ stack: `Error: /v2/x returned status 422 (Corr ID: f5).\n\n${JSON.stringify({ name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'CARD_TYPE_NOT_SUPPORTED' }] })}` });
    expect(summarizePaymentError(raw.slice(0, -6))).toBe('CARD_TYPE_NOT_SUPPORTED');
  });
  it('reads the message or the first stack line of a serialized error', () => {
    expect(summarizePaymentError('{"message":"INVALID_NUMBER","line":3')).toBe('INVALID_NUMBER');
    expect(summarizePaymentError('{"stack":"Error: INVALID_EXPIRY\\n    at Et (https://x')).toBe('INVALID_EXPIRY');
  });
});

describe('latestErrorBySale', () => {
  it('keeps the last error of a checkout', () => {
    expect(assign([start('a', 0)], [error('late', 9), error('early', 3)])).toEqual({ a: 'late' });
  });
  it('splits errors between two checkouts of one visitor', () => {
    expect(assign([start('b', 30), start('a', 0)], [error('one', 29), error('two', 31)])).toEqual({ a: 'one', b: 'two' });
  });
  it('gives a failed attempt to the checkout that follows within the hour', () => {
    expect(assign([start('a', 50)], [error('before', 0)])).toEqual({ a: 'before' });
    expect(assign([start('a', 61)], [error('before', 0)])).toEqual({});
  });
  it('ignores other visitors and errors over a day later', () => {
    expect(assign([start('a', 0)], [error('x', 1, 'w'), error('y', 24 * 60 + 1)])).toEqual({});
  });
});
