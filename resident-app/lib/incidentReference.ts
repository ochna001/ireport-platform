export interface IncidentReferenceFields {
  id?: string | null;
  incident_reference?: string | null;
  reference_year?: number | null;
  reference_number?: number | null;
}

export function getIncidentReference(value: IncidentReferenceFields): string {
  const stored = value.incident_reference?.trim();
  if (stored) return stored.toUpperCase();

  if (value.reference_year && value.reference_number) {
    return `INC-${value.reference_year}-${String(value.reference_number).padStart(5, '0')}`;
  }

  return value.id ? `#${value.id.slice(0, 8).toUpperCase()}` : 'Pending reference';
}
