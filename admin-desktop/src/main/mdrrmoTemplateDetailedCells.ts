import { MDRRMO_TALLY_CATEGORIES, type MdrrmoTallyRecord } from '../shared/mdrrmoTally';
import { MDRRMO_CLINICAL_LABELS, type MdrrmoClinicalDimension, type MdrrmoPatientStatistics, type MdrrmoStatisticsGeography } from '../shared/mdrrmoDetailedStatistics';

type Count = { known: number; missing: number; observed: number; recordedZero: boolean };
type Predicate<T> = (value: T) => boolean | null;
const empty = (): Count => ({ known: 0, missing: 0, observed: 0, recordedZero: false });
const add = (counts: Count[]): Count => counts.reduce((total, count) => ({ known: total.known + count.known, missing: total.missing + count.missing,
  observed: total.observed + count.observed, recordedZero: total.recordedZero || count.recordedZero }), empty());
const shown = (count: Count): number | string => count.missing ? count.known || count.observed || count.recordedZero ? `${count.known} known` : 'Not recorded' : count.known;
const patientTotal = (record: MdrrmoTallyRecord): number | null => Number.isSafeInteger(record.patients) && Number(record.patients) >= 0 ? record.patients : null;
const patientList = (record: MdrrmoTallyRecord): MdrrmoPatientStatistics[] => {
  const list = record.statistics?.patientDemographics;
  return Array.isArray(list) ? list.slice(0, patientTotal(record) ?? list.length) : [];
};
const column = (index: number): string => {
  let result = '';
  for (let value = index; value > 0; value = Math.floor((value - 1) / 26)) result = String.fromCharCode(65 + (value - 1) % 26) + result;
  return result;
};
const colIndex = (name: string): number => [...name].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0);
const name = (value: string): string => value.trim().toUpperCase().replace(/^BARANGAY\s+/, '').replace(/\s*\(POB\.?\)$/, '').trim();
const municipalities = ['BASUD', 'CAPALONGA', 'DAET', 'JOSE PANGANIBAN', 'LABO', 'MERCEDES', 'PARACALE', 'SAN LORENZO RUIZ', 'SAN VICENTE', 'SANTA ELENA', 'TALISAY', 'VINZONS', 'OTHERS'];
const barangays = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'ALAWIHAO', 'AWITAN', 'BAGASBAS', 'BIBIRAO', 'BORABOD', 'CALASGASAN', 'CAMAMBUGAN', 'COBANGBANG', 'DOGONGAN', 'GAHONON', 'GUBAT', 'LAG-ON', 'MAGANG', 'MAMBALITE', 'MANCRUZ', 'PAMORANGON', 'SAN ISIDRO', 'OTHERS'];
const provinces = ['CAMARINES NORTE', 'CAMARINES SUR', 'ALBAY', 'SORSOGON', 'LAGUNA', 'BATANGAS', 'RIZAL', 'CAVITE', 'NCR', 'OTHERS'];

function incidentCount(records: MdrrmoTallyRecord[], predicate: Predicate<MdrrmoTallyRecord>): Count {
  const count = empty();
  for (const record of records) {
    const match = predicate(record);
    if (match === null) count.missing++;
    else { count.observed++; if (match) count.known++; }
  }
  return count;
}

function patientsCount(records: MdrrmoTallyRecord[], predicate: Predicate<MdrrmoPatientStatistics>): Count {
  const count = empty();
  for (const record of records) {
    const total = patientTotal(record), list = patientList(record);
    if (total === 0) count.recordedZero = true;
    for (const patient of list) {
      const match = predicate(patient);
      if (match === null) count.missing++;
      else { count.observed++; if (match) count.known++; }
    }
    if (total === null) count.missing++;
    else count.missing += Math.max(total - list.length, 0);
  }
  return count;
}

function clockBucket(record: MdrrmoTallyRecord): number | null {
  const clock = record.statistics?.timeOfCall;
  if (typeof clock !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(clock)) return null;
  const minutes = Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
  // Original inclusive intervals: 00:00 ends the final bucket. At the sole
  // 13:00 overlap, the earlier-ending bucket wins exactly once; labels stay intact.
  return minutes === 0 ? 23 : Math.ceil(minutes / 60) - 1;
}

function timePatients(records: MdrrmoTallyRecord[], bucket?: number): Count {
  const count = empty();
  for (const record of records) {
    const total = patientTotal(record), recorded = clockBucket(record);
    if (total === 0) { count.recordedZero = true; count.observed++; continue; }
    if (recorded === null) { count.missing++; continue; }
    if (bucket !== undefined && recorded !== bucket) { count.observed++; continue; }
    if (total === null) count.missing++;
    else { count.known += total; count.observed++; }
  }
  return count;
}

const ageBand = (patient: MdrrmoPatientStatistics): number | null => Number.isInteger(patient.ageYears) && patient.ageYears !== null
  && patient.ageYears >= 0 && patient.ageYears <= 120 ? Math.min(10, Math.floor(patient.ageYears / 10)) : null;
const clinical = (patient: MdrrmoPatientStatistics, dimension: MdrrmoClinicalDimension): string[] | null => {
  const values = patient.clinical?.[dimension];
  return Array.isArray(values) && values.every(value => (MDRRMO_CLINICAL_LABELS[dimension] as readonly string[]).includes(value)) ? values : null;
};
const hasClinical = (dimension: MdrrmoClinicalDimension, label: string): Predicate<MdrrmoPatientStatistics> => patient => {
  const values = clinical(patient, dimension); return values === null ? null : values.includes(label);
};
function geographic(geography: MdrrmoStatisticsGeography | undefined, level: 'barangay' | 'municipality' | 'province', labels: string[]): string | null {
  if (!geography?.province) return null;
  if (level === 'barangay') {
    if (!geography.municipality) return null;
    if (name(geography.municipality) !== 'DAET') return 'OTHERS';
  }
  const value = geography[level];
  return value ? labels.includes(name(value)) ? name(value) : 'OTHERS' : null;
}

/** Only numeric result cells in one original quarter sheet; never changes labels or objects. */
export function detailedTemplateValues(input: MdrrmoTallyRecord[]): Record<string, number | string | null> {
  const records = [...new Map(input.map(record => [record.id, record])).values()]
    .filter(record => MDRRMO_TALLY_CATEGORIES.some(category => category.key === record.category));
  const groups = MDRRMO_TALLY_CATEGORIES.map(category => records.filter(record => record.category === category.key));
  const result: Record<string, number | string | null> = {};
  const write = (col: string | number, row: number, count: Count) => { result[`${typeof col === 'number' ? column(col) : col}${row}`] = shown(count); };
  const ranks = (col: string | number, rows: number[], counts: Count[]) => {
    const complete = counts.every(count => count.missing === 0);
    rows.forEach((row, index) => { result[`${typeof col === 'number' ? column(col) : col}${row}`] = complete
      ? 1 + counts.filter((count, other) => count.known > counts[index].known || (count.known === counts[index].known && other < index)).length : null; });
  };
  const byCategory = (firstCol: string, stride: number, rows: number[], count: (group: MdrrmoTallyRecord[], rowIndex: number) => Count,
    totalCol?: string, rankCol?: string) => {
    const totals = rows.map(() => [] as Count[]);
    groups.forEach((group, category) => {
      const col = colIndex(firstCol) + category * stride;
      const counts = rows.map((row, index) => { const value = count(group, index); write(col, row, value); totals[index].push(value); return value; });
      if (stride === 2) ranks(col + 1, rows, counts);
    });
    if (totalCol) rows.forEach((row, index) => write(totalCol, row, add(totals[index])));
    if (rankCol) ranks(rankCol, rows, totals.map(add));
  };

  const hourRows = Array.from({ length: 24 }, (_, index) => index + 13);
  groups.forEach((group, category) => {
    const col = colIndex('AN') + category * 3;
    const counts = hourRows.map((row, bucket) => {
      const count = incidentCount(group, record => clockBucket(record) === null ? null : clockBucket(record) === bucket);
      write(col, row, count); write(col + 1, row, timePatients(group, bucket)); return count;
    });
    ranks(col + 2, hourRows, counts);
    write(col, 37, incidentCount(group, record => clockBucket(record) === null ? null : true));
    write(col + 1, 38, timePatients(group));
  });
  hourRows.forEach((row, bucket) => {
    write('BL', row, incidentCount(records, record => clockBucket(record) === null ? null : clockBucket(record) === bucket));
    write('BM', row, timePatients(records, bucket));
  });
  write('AN', 40, incidentCount(records, record => clockBucket(record) === null ? null : true));
  write('AR', 40, timePatients(records));

  for (const [level, labels, first, total] of [
    ['barangay', barangays, 12, 38], ['municipality', municipalities, 42, 55], ['province', provinces, 59, 69],
  ] as const) {
    const rows = labels.map((_, index) => first + index);
    byCategory('BP', 2, rows, (group, index) => incidentCount(group, record => {
      const value = geographic(record.statistics?.incidentGeography, level, [...labels]); return value === null ? null : value === labels[index];
    }));
    groups.forEach((group, category) => write(colIndex('BP') + category * 2, total, incidentCount(group,
      record => geographic(record.statistics?.incidentGeography, level, [...labels]) === null ? null : true)));
  }
  byCategory('CL', 1, municipalities.map((_, index) => index + 41), (group, index) => patientsCount(group, patient => {
    const value = geographic(patient.residenceGeography, 'municipality', municipalities); return value === null ? null : value === municipalities[index];
  }), 'CT', 'CU');

  const ageRows = Array.from({ length: 11 }, (_, index) => index + 14);
  byCategory('HM', 2, ageRows, (group, index) => patientsCount(group, patient => ageBand(patient) === null ? null : ageBand(patient) === index), 'IC', 'ID');
  groups.forEach((group, index) => write(colIndex('HM') + index * 2, 25, patientsCount(group, patient => ageBand(patient) === null ? null : true)));
  write('IC', 25, patientsCount(records, patient => ageBand(patient) === null ? null : true));
  const missingAge = empty();
  for (const record of records) {
    const total = patientTotal(record), list = patientList(record);
    missingAge.known += list.filter(patient => ageBand(patient) === null).length;
    if (total === null) missingAge.missing++;
    else { missingAge.known += Math.max(total - list.length, 0); missingAge.observed++; if (total === 0) missingAge.recordedZero = true; }
  }
  write('HN', 27, missingAge);
  byCategory('IG', 1, [14, 15], (group, index) => patientsCount(group, patient => patient.sex === null ? null : patient.sex === (index ? 'Female' : 'Male')), 'IO', 'IP');
  groups.forEach((group, category) => {
    const firstRow = category < 4 ? 15 : 29, firstCol = colIndex('IS') + (category % 4) * 4;
    for (const [offset, sex] of [[0, 'Male'], [2, 'Female']] as const) {
      const rows = Array.from({ length: 11 }, (_, index) => firstRow + index);
      const counts = rows.map((row, index) => {
        const count = patientsCount(group, patient => {
          const age = ageBand(patient);
          if ((age !== null && age !== index) || (patient.sex !== null && patient.sex !== sex)) return false;
          return age === null || patient.sex === null ? null : true;
        });
        write(firstCol + offset, row, count); return count;
      });
      ranks(firstCol + offset + 1, rows, counts);
    }
  });

  const illnessRows = MDRRMO_CLINICAL_LABELS.illness.map((_, index) => 24 + index);
  const illnessCounts = illnessRows.map((row, index) => { const count = patientsCount(records, hasClinical('illness', MDRRMO_CLINICAL_LABELS.illness[index])); write('FM', row, count); return count; });
  ranks('FN', illnessRows, illnessCounts);
  const impressionRows: Record<string, number> = { BURNS: 61, HYPOTHERMIA: 43, POISONING: 79, SEIZURES: 46, STROKE: 47, 'OTHER MEDICAL': 44 };
  for (const [label, row] of Object.entries(impressionRows)) write('FM', row, patientsCount(records, hasClinical('illnessImpression', label)));
  // Other impression rows cannot be ranked or zeroed: the source form does not collect them.
  write('FU', 44, patientsCount(groups[0], hasClinical('illnessImpression', 'BURNS')));
  byCategory('FU', 2, MDRRMO_CLINICAL_LABELS.dcap.map((_, index) => 19 + index),
    (group, index) => patientsCount(group, hasClinical('dcap', MDRRMO_CLINICAL_LABELS.dcap[index])), 'GK', 'GL');
  for (const [dimension, first] of [['woundCare', 12], ['immobilization', 19]] as const) {
    const rows = MDRRMO_CLINICAL_LABELS[dimension].map((_, index) => first + index);
    const counts = rows.map((row, index) => { const count = patientsCount(records, hasClinical(dimension, MDRRMO_CLINICAL_LABELS[dimension][index])); write('GO', row, count); return count; });
    ranks('GP', rows, counts);
  }
  const broad = MDRRMO_CLINICAL_LABELS.bodyParts.slice(0, 16);
  byCategory('LS', 1, broad.map((_, index) => 12 + index), (group, index) => patientsCount(group, patient => {
    const values = clinical(patient, 'bodyParts'); return values === null ? null : values.some(value => value === broad[index] || value === `${broad[index]} Right` || value === `${broad[index]} Left`);
  }), 'MA');
  const specific = ['Head', 'Face', 'Neck', ...MDRRMO_CLINICAL_LABELS.bodyParts.slice(16, 42)];
  byCategory('LS', 1, specific.map((_, index) => 32 + index), (group, index) => patientsCount(group, patient => {
    const values = clinical(patient, 'bodyParts'), label = specific[index];
    if (values === null) return null;
    if (values.includes(label)) return true;
    const parent = label.replace(/ (Right|Left)$/, '');
    if (parent !== label && values.includes(parent) && !values.includes(`${parent} Right`) && !values.includes(`${parent} Left`)) return null;
    return false;
  }), 'MA');
  return result;
}
