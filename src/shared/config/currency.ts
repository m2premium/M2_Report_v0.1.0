export const SUPPORTED_BILLING_CURRENCIES = ['NGN', 'USD'] as const;

export type BillingCurrency = (typeof SUPPORTED_BILLING_CURRENCIES)[number];

export const DEFAULT_USD_TO_NGN_RATE = 1600;
const LEGACY_GBP_TO_USD_RATE = 1.27;
const LEGACY_EUR_TO_USD_RATE = 1.08;

export function isBillingCurrency(value: string): value is BillingCurrency {
  const upper = value.trim().toUpperCase();
  return upper === 'NGN' || upper === 'USD';
}

export function getCurrencySymbol(currency: string): string {
  switch (currency.trim().toUpperCase()) {
    case 'NGN':
      return '₦';
    case 'USD':
      return '$';
    case 'GBP':
      return '£';
    case 'EUR':
      return '€';
    default:
      return `${currency.trim().toUpperCase()} `;
  }
}

export function getCurrencyLabel(currency: string): string {
  switch (currency.trim().toUpperCase()) {
    case 'NGN':
      return 'Naira (NGN)';
    case 'USD':
      return 'Dollar (USD)';
    default:
      return currency.trim().toUpperCase();
  }
}

export function getAlternateBillingCurrency(
  currency: BillingCurrency,
): BillingCurrency {
  return currency === 'NGN' ? 'USD' : 'NGN';
}

export function formatBillingMoney(
  amountMinor: number,
  currency: string,
): string {
  const upper = currency.trim().toUpperCase();
  const major = amountMinor / 100;
  const formattedNumber = major.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const symbol = getCurrencySymbol(upper);
  if (symbol.endsWith(' ')) {
    return `${symbol}${formattedNumber}`;
  }
  return `${symbol}${formattedNumber}`;
}

export function convertPlanAmountMinor(
  baseAmountMinor: number,
  fromCurrency: string,
  toCurrency: BillingCurrency,
  usdToNgnRate: number = DEFAULT_USD_TO_NGN_RATE,
): number {
  const from = fromCurrency.trim().toUpperCase();
  const safeRate = Number.isFinite(usdToNgnRate) && usdToNgnRate > 0
    ? usdToNgnRate
    : DEFAULT_USD_TO_NGN_RATE;

  if (from === toCurrency) {
    return Math.max(100, Math.round(baseAmountMinor));
  }

  let usdMinor: number;
  switch (from) {
    case 'USD':
      usdMinor = baseAmountMinor;
      break;
    case 'NGN':
      usdMinor = baseAmountMinor / safeRate;
      break;
    case 'GBP':
      usdMinor = baseAmountMinor * LEGACY_GBP_TO_USD_RATE;
      break;
    case 'EUR':
      usdMinor = baseAmountMinor * LEGACY_EUR_TO_USD_RATE;
      break;
    default:
      usdMinor = baseAmountMinor;
      break;
  }

  const converted =
    toCurrency === 'NGN' ? usdMinor * safeRate : usdMinor;

  return Math.max(100, Math.round(converted));
}
