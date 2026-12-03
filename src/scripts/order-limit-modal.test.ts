import { describe, it, expect, beforeEach, vi } from 'vitest';
import { showOrderLimitModal } from './order-limit-modal';

const modal = () => document.querySelector('[data-autonnel-order-limit]');
const buttons = () => Array.from(document.querySelectorAll('[data-autonnel-order-limit] button')) as HTMLButtonElement[];

describe('order limit modal', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('shows the message with Close and View my order', () => {
    showOrderLimitModal({ message: 'Limit hit', previousOrderUrl: 'https://x/t?orderId=s1', lang: 'en' });
    expect(modal()?.textContent).toContain('Limit hit');
    expect(buttons().map((b) => b.textContent)).toEqual(['View my order', 'Close']);
  });

  it('navigates the same window on View my order', () => {
    const assign = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', { configurable: true, value: { ...original, assign, href: original.href } });
    showOrderLimitModal({ message: 'm', previousOrderUrl: 'https://x/t?orderId=s1', lang: 'en' });
    buttons().find((b) => b.textContent === 'View my order')!.click();
    expect(assign).toHaveBeenCalledWith('https://x/t?orderId=s1');
    Object.defineProperty(window, 'location', { configurable: true, value: original });
  });

  it('has no View button without a url', () => {
    showOrderLimitModal({ message: 'm', previousOrderUrl: null, lang: 'en' });
    expect(buttons().map((b) => b.textContent)).toEqual(['Close']);
  });

  it('removes the modal on Close', () => {
    showOrderLimitModal({ message: 'm', previousOrderUrl: null, lang: 'en' });
    buttons()[0].click();
    expect(modal()).toBeNull();
  });

  it('keeps a single modal when opened twice', () => {
    showOrderLimitModal({ message: 'a', previousOrderUrl: null, lang: 'en' });
    showOrderLimitModal({ message: 'b', previousOrderUrl: null, lang: 'en' });
    expect(document.querySelectorAll('[data-autonnel-order-limit]')).toHaveLength(1);
    expect(modal()?.textContent).toContain('b');
  });

  it('renders markup in the message literally', () => {
    showOrderLimitModal({ message: 'x <b>bold</b>', previousOrderUrl: null, lang: 'en' });
    expect(modal()?.querySelector('b')).toBeNull();
    expect(modal()?.textContent).toContain('<b>bold</b>');
  });

  it('localizes button labels', () => {
    showOrderLimitModal({ message: 'm', previousOrderUrl: 'https://x', lang: 'de' });
    expect(buttons().map((b) => b.textContent)).toEqual(['Meine Bestellung ansehen', 'Schließen']);
  });

  it('omits View my order for non-http urls', () => {
    showOrderLimitModal({ message: 'm', previousOrderUrl: 'javascript:alert(1)', lang: 'en' });
    expect(buttons().map((b) => b.textContent)).toEqual(['Close']);
  });

  it('focuses the first button and restores focus on close', () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    showOrderLimitModal({ message: 'm', previousOrderUrl: 'https://x', lang: 'en' });
    expect(document.activeElement).toBe(buttons()[0]);
    buttons().find((b) => b.textContent === 'Close')!.click();
    expect(document.activeElement).toBe(opener);
  });

  it('closes on Escape and removes the listener', () => {
    const remove = vi.spyOn(document, 'removeEventListener');
    showOrderLimitModal({ message: 'm', previousOrderUrl: null, lang: 'en' });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(modal()).toBeNull();
    expect(remove).toHaveBeenCalledWith('keydown', expect.any(Function));
  });

  it('removes the previous listener when reopened and labels the dialog', () => {
    const remove = vi.spyOn(document, 'removeEventListener');
    showOrderLimitModal({ message: 'a', previousOrderUrl: null, lang: 'en' });
    showOrderLimitModal({ message: 'b', previousOrderUrl: null, lang: 'en' });
    expect(remove).toHaveBeenCalledWith('keydown', expect.any(Function));
    const id = modal()!.getAttribute('aria-labelledby')!;
    expect(document.getElementById(id)?.textContent).toBe('b');
  });

  it('returns focus to the original opener after a replacement', () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    showOrderLimitModal({ message: 'a', previousOrderUrl: null, lang: 'en' });
    showOrderLimitModal({ message: 'b', previousOrderUrl: null, lang: 'en' });
    buttons()[0].click();
    expect(document.activeElement).toBe(opener);
  });
});
