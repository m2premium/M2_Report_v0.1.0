import { describe, expect, it } from 'vitest';
import {
  DEFAULT_USD_TO_NGN_RATE,
  convertPlanAmountMinor,
  formatBillingMoney,
  getAlternateBillingCurrency,
} from '../src/shared/config/currency.ts';

describe('Dual-currency billing helpers (NGN & USD)', () => {
  it('formats NGN and USD with proper currency symbols and grouping', () => {
    expect(formatBillingMoney(4900000, 'NGN')).toBe('₦49,000.00');
    expect(formatBillingMoney(4900, 'USD')).toBe('$49.00');
  });

  it('converts accurately between USD and NGN without losing precision', () => {
    expect(
      convertPlanAmountMinor(4900, 'USD', 'NGN', DEFAULT_USD_TO_NGN_RATE),
    ).toBe(4900 * DEFAULT_USD_TO_NGN_RATE);

    expect(
      convertPlanAmountMinor(
        4900 * DEFAULT_USD_TO_NGN_RATE,
        'NGN',
        'USD',
        DEFAULT_USD_TO_NGN_RATE,
      ),
    ).toBe(4900);

    expect(convertPlanAmountMinor(2500000, 'NGN', 'NGN', 1600)).toBe(2500000);
    expect(convertPlanAmountMinor(1500, 'USD', 'USD', 1600)).toBe(1500);
    expect(getAlternateBillingCurrency('NGN')).toBe('USD');
    expect(getAlternateBillingCurrency('USD')).toBe('NGN');
  });
});
