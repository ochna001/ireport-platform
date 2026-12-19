export const MDRRMO_TALLY_CATEGORIES = [
  { key: 'vehicular_accident', label: 'VEHICULAR ACCIDENT' },
  { key: 'medical_attention', label: 'MEDICAL ATTENTION' },
  { key: 'patient_transport', label: 'PATIENT TRANSPORT' },
  { key: 'open_water_incident', label: 'OPEN WATER INCIDENT' },
  { key: 'drowning_incident', label: 'DROWNING INCIDENT' },
  { key: 'maritime_incident', label: 'MARITIME INCIDENT' },
  { key: 'fire_incident', label: 'FIRE INCIDENT' },
  { key: 'special_cases', label: 'SPECIAL CASES' },
] as const;

export type MdrrmoTallyCategory = typeof MDRRMO_TALLY_CATEGORIES[number]['key'];
export interface MdrrmoTallyRequest { fromDate: string; toDate: string; stationId?: number; category?: MdrrmoTallyCategory; }
export interface MdrrmoTallyExportRequest extends MdrrmoTallyRequest { format?: 'xlsx' | 'csv'; variant?: 'tally' | 'details'; }
export interface MdrrmoTallyRecord {
  id: string;
  reference: string;
  reportedAt: string;
  publishedAt: string;
  stationName: string;
  category: MdrrmoTallyCategory | null;
  patients: number | null;
  statistics?: import('./mdrrmoDetailedStatistics').MdrrmoReportStatistics;
  issues: string[];
}
export interface MdrrmoTallyData {
  fromDate: string;
  toDate: string;
  scopeLabel: string;
  generatedAt: string;
  records: MdrrmoTallyRecord[];
  excludedNonEmergency: number;
  excludedDisaster?: number;
}
export interface MdrrmoTallySaveResult { success: boolean; canceled?: boolean; path?: string; warning?: string; }

export function validateTallyRequest(value: MdrrmoTallyRequest): MdrrmoTallyRequest {
  for (const date of [value?.fromDate, value?.toDate]) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
      || Number(date.slice(0, 4)) < 1900 || Number(date.slice(0, 4)) > 2100
      || !Number.isFinite(Date.parse(`${date}T00:00:00+08:00`))
      || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
      throw new Error('Choose valid tally dates between 1900 and 2100.');
    }
  }
  if (value.fromDate > value.toDate) throw new Error('The end date must be on or after the start date.');
  if (Number(value.toDate.slice(0, 4)) - Number(value.fromDate.slice(0, 4)) > 10) {
    throw new Error('Choose a tally range of ten years or less.');
  }
  if (value.stationId !== undefined && (!Number.isSafeInteger(value.stationId) || value.stationId <= 0)) {
    throw new Error('Choose a valid MDRRMO station.');
  }
  if(value.category!==undefined&&!MDRRMO_TALLY_CATEGORIES.some(c=>c.key===value.category))throw new Error('Choose a valid MDRRMO reporting category.');
  return { ...(value.category?{category:value.category}:{}), fromDate: value.fromDate, toDate: value.toDate, stationId: value.stationId };
}

export function tallyReceivedDate(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime()) ? new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10) : '';
}

export interface TallyCell { incidents: number; patients: number; unknownPatients: number; incidentRank: number; patientRank: number | null; }
export interface TallyPeriod { key: string; label: string; categories: Record<MdrrmoTallyCategory, TallyCell>; uncategorized: number; }
export interface TallyDisplayPeriod extends TallyPeriod { included: boolean; }

/** Preserve the template's calendar rows without showing out-of-scope months as zero activity. */
export function buildTallyDisplayPeriods(data: MdrrmoTallyData, grouping: 'month' | 'quarter'): TallyDisplayPeriod[] {
  validateTallyRequest(data);
  const selected = new Map(buildTallyPeriods(data, grouping).map(period => [period.key, period]));
  const frame = { ...data, fromDate: `${data.fromDate.slice(0, 4)}-01-01`, toDate: `${data.toDate.slice(0, 4)}-12-31`,
    records: data.records.filter(record => { const date = tallyReceivedDate(record.reportedAt); return date >= data.fromDate && date <= data.toDate; }) };
  return buildTallyPeriods(frame, grouping).map(period => ({ ...(selected.get(period.key) || period), included: selected.has(period.key) }));
}

export function buildTallyPeriods(data: MdrrmoTallyData, grouping: 'month' | 'quarter'): TallyPeriod[] {
  validateTallyRequest(data);
  const periods: TallyPeriod[] = [];
  let cursor = new Date(`${data.fromDate.slice(0, 7)}-01T00:00:00Z`);
  const end = Date.parse(`${data.toDate}T23:59:59Z`);
  while (cursor.getTime() <= end) {
    const year = cursor.getUTCFullYear();
    const month = cursor.getUTCMonth();
    const key = grouping === 'month' ? `${year}-${String(month + 1).padStart(2, '0')}` : `${year}-Q${Math.floor(month / 3) + 1}`;
    if (!periods.some(period => period.key === key)) periods.push({ key,
      label: grouping === 'month' ? cursor.toLocaleString('en-PH', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : `Q${Math.floor(month / 3) + 1} ${year}`,
      categories: Object.fromEntries(MDRRMO_TALLY_CATEGORIES.map(category => [category.key, {
        incidents: 0, patients: 0, unknownPatients: 0, incidentRank: 0, patientRank: null,
      }])) as TallyPeriod['categories'], uncategorized: 0 });
    cursor.setUTCMonth(month + 1);
  }
  const seen = new Set<string>();
  for (const record of data.records) {
    if (seen.has(record.id)) continue;
    seen.add(record.id);
    const date = tallyReceivedDate(record.reportedAt);
    if (!date || date < data.fromDate || date > data.toDate) continue;
    const key = grouping === 'month' ? date.slice(0, 7) : `${date.slice(0, 4)}-Q${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1}`;
    const period = periods.find(item => item.key === key);
    if (!period) continue;
    if (!record.category || !period.categories[record.category]) { period.uncategorized++; continue; }
    const cell = period.categories[record.category];
    cell.incidents++;
    if (record.patients === null) cell.unknownPatients++;
    else cell.patients += record.patients;
  }
  for (const category of MDRRMO_TALLY_CATEGORIES) {
    periods.forEach((period, index) => {
      const cell = period.categories[category.key];
      cell.incidentRank = 1 + periods.filter((other, otherIndex) => other.categories[category.key].incidents > cell.incidents
        || (other.categories[category.key].incidents === cell.incidents && otherIndex < index)).length;
      // Unknown patient totals cannot be fairly ranked against complete periods.
      if (periods.every(other => other.categories[category.key].unknownPatients === 0)) cell.patientRank = 1 + periods.filter((other, otherIndex) => other.categories[category.key].patients > cell.patients
        || (other.categories[category.key].patients === cell.patients && otherIndex < index)).length;
    });
  }
  return periods;
}
