import { describe, expect, it } from 'vitest';
import { formatPhoneDisplay, normalizePhone } from './phone';

describe('Chunk 16l — Sri Lanka phone normalization & display formatting', () => {
  it('normalizes Sri Lanka phone formats to +94XXXXXXXXX', () => {
    expect(normalizePhone('077 029 0008')).toBe('+94770290008');
    expect(normalizePhone('077-029-0008')).toBe('+94770290008');
    expect(normalizePhone('+94 77 029 0008')).toBe('+94770290008');
    expect(normalizePhone('94770290008')).toBe('+94770290008');
    expect(normalizePhone('0094770290008')).toBe('+94770290008');
    expect(normalizePhone('0112345678')).toBe('+94112345678');
    expect(normalizePhone('770290008')).toBe('+94770290008');
    expect(normalizePhone('12345')).toBe('12345');
    expect(normalizePhone('')).toBe('');
    expect(normalizePhone(null)).toBe('');
  });

  it('formats Sri Lanka numbers in local readable 3-3-4 format', () => {
    expect(formatPhoneDisplay('0770290008')).toBe('077 029 0008');
    expect(formatPhoneDisplay('+94770290008')).toBe('077 029 0008');
    expect(formatPhoneDisplay('077 029 0008')).toBe('077 029 0008');
    expect(formatPhoneDisplay('94770290008')).toBe('077 029 0008');
    expect(formatPhoneDisplay('770290008')).toBe('077 029 0008');
    expect(formatPhoneDisplay('0112345678')).toBe('011 234 5678');
    expect(formatPhoneDisplay('12345')).toBe('12345');
    expect(formatPhoneDisplay('+441234567890')).toBe('+441234567890');
    expect(formatPhoneDisplay('', '+94770290008')).toBe('077 029 0008');
    expect(formatPhoneDisplay(null, null)).toBe('');
  });
});
