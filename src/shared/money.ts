// Formatting only. All amounts come from the OMS; nothing here computes a price.
export const CURRENCY_AR: Record<string, string> = {
  SYP: 'ل.س', JOD: 'د.أ', SAR: 'ر.س', AED: 'د.إ', EGP: 'ج.م', IQD: 'د.ع', USD: '$',
};

export function moneyText(value: number, currency: string, minor = 2): string {
  const n = Number(value).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: Math.max(0, Math.min(6, minor)) });
  return `${n} ${CURRENCY_AR[currency] ?? currency}`;
}
