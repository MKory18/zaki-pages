// National phone rules per country (report §5.3.3). Display/validation copy only:
// customer identity is owned by the OMS.
export interface PhoneRule {
  dial: string;
  national: string;
  countryName: string;
  example: string;
  acceptsForeign?: boolean;
}

export const PHONE_RULES: Record<string, PhoneRule> = {
  SY: { dial: '963', national: '^(9\\d{8}|(11|21|31|33|41|43|51|52|53)\\d{6,7})$', countryName: 'سوري', example: '09XXXXXXXX', acceptsForeign: true },
  JO: { dial: '962', national: '^(7[789]\\d{7}|[23568]\\d{7})$', countryName: 'أردني', example: '07XXXXXXXX' },
  SA: { dial: '966', national: '^(5\\d{8}|1\\d{7,8})$', countryName: 'سعودي', example: '05XXXXXXXX' },
  AE: { dial: '971', national: '^(5[024568]\\d{7}|[234679]\\d{7})$', countryName: 'إماراتي', example: '05XXXXXXXX' },
  EG: { dial: '20', national: '^(1[0125]\\d{8}|[23]\\d{7,8}|\\d{2}\\d{6,7})$', countryName: 'مصري', example: '01XXXXXXXXX' },
  IQ: { dial: '964', national: '^(7[3-9]\\d{8}|[1-6]\\d{7,8})$', countryName: 'عراقي', example: '07XXXXXXXXX' },
};

export function latinDigits(s: string): string {
  return s
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
}

function nationalDigits(raw: string, dial: string): string {
  let d = latinDigits(raw).trim();
  const intl = d.startsWith('+') || d.startsWith('00');
  d = d.replace(/\D/g, '');
  if (intl) d = d.replace(/^00/, '');
  if (d.startsWith(dial) && d.length - dial.length > 6) d = d.slice(dial.length);
  return d.replace(/^0/, '');
}

export function isValidPhone(raw: string, country: string): boolean {
  const latin = latinDigits(raw).trim();
  if (!/^[+0-9()\s-]+$/.test(latin)) return false;
  const rule = PHONE_RULES[country];
  const digits = latin.replace(/\D/g, '');
  if (!rule) return digits.length >= 7 && digits.length <= 15;
  if (new RegExp(rule.national).test(nationalDigits(latin, rule.dial))) return true;
  if (rule.acceptsForeign) {
    const f = digits.replace(/^00/, '').replace(/^0+/, '');
    return f.length >= 10 && f.length <= 15 && !f.startsWith(rule.dial) && !(f.startsWith('9') && f.length <= 10);
  }
  return false;
}

export function phoneError(country: string): string {
  const rule = PHONE_RULES[country];
  if (!rule) return 'يرجى إدخال رقم هاتف صحيح.';
  if (rule.acceptsForeign) return `يرجى إدخال رقم هاتف ${rule.countryName} صحيح، أو رقم دولي كامل برمز بلده.`;
  return `يرجى إدخال رقم هاتف ${rule.countryName} صحيح.`;
}

/** Digits with the ORDER country's dial code, for hashing into Meta CAPI. */
export function phoneForMatching(raw: string, country: string): string {
  const rule = PHONE_RULES[country];
  if (!rule) return latinDigits(raw).replace(/\D/g, '').replace(/^00/, '');
  const national = nationalDigits(raw, rule.dial);
  if (new RegExp(rule.national).test(national)) return rule.dial + national;
  return latinDigits(raw).replace(/\D/g, '').replace(/^00/, '').replace(/^0+/, '');
}
