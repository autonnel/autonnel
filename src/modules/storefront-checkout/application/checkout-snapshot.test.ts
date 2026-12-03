import { describe, it, expect } from 'vitest';
import { BuyerContact, Address } from '../domain/value-objects/buyer-contact';
import { ContactHandle } from '../domain/value-objects/contact-handle';
import { buildCheckoutSnapshot, snapshotBuyerPhone } from './checkout-snapshot';

const address = Address.create({ line1: 'Main 1', city: 'Warszawa', countryCode: 'PL', postalCode: '00-001' });

function snapshotFor(buyer: BuyerContact) {
  return buildCheckoutSnapshot({ lines: [], buyer, sessionId: 'sess_1' });
}

describe('checkout snapshot buyer phone', () => {
  it('keeps the phone when email is the contact channel', () => {
    const snap = snapshotFor(BuyerContact.create({
      fullName: 'Jan', handle: ContactHandle.fromEmail('jan@example.com', () => 'h'), address, phone: '+48 600 100 200',
    }));
    expect(snap.buyer.channel).toBe('email');
    expect(snap.buyer.phone).toBe('+48 600 100 200');
    expect(snapshotBuyerPhone(snap.buyer)).toBe('+48 600 100 200');
  });

  it('omits the phone when none was entered', () => {
    const snap = snapshotFor(BuyerContact.create({ fullName: 'Jan', handle: ContactHandle.fromEmail('jan@example.com', () => 'h'), address }));
    expect('phone' in snap.buyer).toBe(false);
    expect(snapshotBuyerPhone(snap.buyer)).toBeUndefined();
  });

  it('falls back to the contact handle for phone-channel buyers and older snapshots', () => {
    expect(snapshotBuyerPhone({ fullName: '', address: {}, channel: 'phone', normalized: '+48600100200', hashedIdentity: 'h' })).toBe('+48600100200');
    expect(snapshotBuyerPhone({ fullName: '', address: {}, channel: 'email', normalized: 'a@b.c', hashedIdentity: 'h' })).toBeUndefined();
    expect(snapshotBuyerPhone(null)).toBeUndefined();
  });
});
