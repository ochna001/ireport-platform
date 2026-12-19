export const normalizePhilippineMobileNumber = (value: string): string => {
  return String(value || '').replace(/[^0-9]/g, '');
};

export const isValidPhilippineMobileNumber = (value: string): boolean => {
  return /^09\d{9}$/.test(normalizePhilippineMobileNumber(value));
};

/**
 * Formats a Philippine mobile number as 09XX XXX XXXX for display.
 * Only formats if the digits form a valid or partial valid number.
 */
export const formatPhilippineMobileNumber = (value: string): string => {
  const digits = normalizePhilippineMobileNumber(value);
  if (digits.length === 0) return '';
  if (digits.length <= 4) return digits;
  if (digits.length <= 7) return `${digits.slice(0, 4)} ${digits.slice(4)}`;
  return `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7, 11)}`;
};

/**
 * Returns a validation message for a Philippine mobile number.
 * Returns null if valid or empty.
 */
export const getPhoneValidationMessage = (value: string): string | null => {
  const digits = normalizePhilippineMobileNumber(value);
  if (digits.length === 0) return null; // Empty is optional
  if (!digits.startsWith('09')) return 'Must start with 09';
  if (digits.length < 11) return `${11 - digits.length} more digit${11 - digits.length > 1 ? 's' : ''} needed`;
  if (digits.length > 11) return 'Too many digits (should be 11)';
  return null; // Valid
};

export const sanitizeName = (value: string): string => {
  return String(value || '').trim().replace(/\s+/g, ' ');
};

export const isValidPersonName = (value: string): boolean => {
  const name = sanitizeName(value);
  return name.length >= 2 && name.length <= 100;
};

export const hasUsableLocationText = (value: string): boolean => {
  const text = String(value || '').trim();
  return text.length >= 3 && text !== 'Location not available' && text !== 'Address unavailable';
};
export const REPORT_DESCRIPTION_MIN = 10;
export const REPORT_DESCRIPTION_MAX = 4000;

export const isValidReportDescription = (value: string): boolean => {
  const length = Array.from(value.trim()).length;
  return length >= REPORT_DESCRIPTION_MIN && length <= REPORT_DESCRIPTION_MAX;
};

export const reportValidationMessage = (keys: readonly string[], language: 'en' | 'tl'): string => {
  if (keys.includes('description')) return language === 'tl'
    ? 'Ikuwento ang nangyari gamit ang 10–4,000 character. Pindutin ang I-edit ang detalye para magdagdag.'
    : 'Describe what happened using 10–4,000 characters. Tap Edit details to add where you saw it or what help is needed.';
  if (keys.some(key => key.startsWith('reporter_'))) return language === 'tl'
    ? 'Pakisuri ang iyong pangalan at edad bago ipadala. Ang edad ay dapat 13 hanggang 120.'
    : 'Please check your name and age before sending. Age must be a whole number from 13 to 120.';
  return language === 'tl'
    ? 'Pakisuri ang address at pin ng insidente sa I-edit ang detalye. Naka-save pa ang draft mo.'
    : 'Check the incident address and pin in Edit details. Your draft is still saved.';
};
