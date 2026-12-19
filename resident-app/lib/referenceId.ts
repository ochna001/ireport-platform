export const isUUID = (text: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text.trim());

export const isShortId = (text: string): boolean =>
  /^[0-9a-f]{4,8}$/i.test(text.trim());

export const isIncidentReference = (text: string): boolean =>
  /^INC-\d{4}-\d{5,}$/i.test(text.trim());

export const extractReferenceId = (text: string): string | null => {
  const cleaned = text.replace(/\n/g, ' ');

  const incidentReferenceMatch = cleaned.match(/\bINC-\d{4}-\d{5,}\b/i);
  if (incidentReferenceMatch) return incidentReferenceMatch[0].toUpperCase();

  const uuidMatch = cleaned.match(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
  );
  if (uuidMatch) return uuidMatch[0].toLowerCase();

  const normalized = cleaned
    .replace(/reference\s*id\s*:?\s*/gi, ' ')
    .replace(/\bid\s*:?\s*#?\s*/gi, ' ')
    .replace(/#/g, ' ');
  const shortMatch = normalized.match(/\b[0-9a-f]{4,8}\b/i);
  return shortMatch ? shortMatch[0].toLowerCase() : null;
};
