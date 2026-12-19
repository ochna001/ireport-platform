import { buildTallyDisplayPeriods, MDRRMO_TALLY_CATEGORIES, tallyReceivedDate, validateTallyRequest,
  type MdrrmoTallyData, type TallyCell, type TallyDisplayPeriod } from '../shared/mdrrmoTally';

type CsvValue = string | number;
const COLUMN_COUNT = 37;
const patientValue = (cell: Pick<TallyCell, 'incidents' | 'patients' | 'unknownPatients'>): CsvValue =>
  cell.unknownPatients ? (cell.incidents > cell.unknownPatients ? `${cell.patients} known` : 'Not recorded') : cell.patients;

/** Plain cells, UTF-8 BOM and RFC-style quoting for Excel/Sheets imports. */
export function createMdrrmoTallyCsv(data: MdrrmoTallyData): Buffer {
  validateTallyRequest(data);
  const rows: CsvValue[][] = [];
  const put = (row: number, column: number, value: CsvValue) => {
    while (rows.length < row) rows.push(Array<CsvValue>(COLUMN_COUNT).fill(''));
    rows[row - 1][column - 1] = value;
  };
  put(1, 11, 'Republic of the Philippines');
  put(2, 11, 'Province of Camarines Norte');
  put(3, 11, data.scopeLabel);
  put(4, 11, 'MUNICIPAL DISASTER RISK REDUCTION MANAGEMENT OFFICE');
  put(6, 11, 'OPERATION AND WARNING DIVISION');
  put(9, 2, `${data.scopeLabel} | ${data.fromDate} to ${data.toDate} | Published final reports only | Report received date (Philippine time)`);
  const multipleYears = data.fromDate.slice(0, 4) !== data.toDate.slice(0, 4);
  const total = (cells: Pick<TallyCell, 'incidents' | 'patients' | 'unknownPatients'>[]) => cells.reduce((sum, cell) => ({
    incidents: sum.incidents + cell.incidents, patients: sum.patients + cell.patients,
    unknownPatients: sum.unknownPatients + cell.unknownPatients,
  }), { incidents: 0, patients: 0, unknownPatients: 0 });
  const block = (headerRow: number, periods: TallyDisplayPeriod[], quarterly: boolean) => {
    put(headerRow, 2, quarterly ? 'QUARTERLY' : 'MONTH');
    MDRRMO_TALLY_CATEGORIES.forEach((category, index) => {
      const column = 3 + index * 4;
      put(headerRow, column, category.label);
      ['INCIDENTS', 'RANK', 'PATIENTS', 'RANK'].forEach((label, offset) => put(headerRow + 1, column + offset, label));
    });
    if (quarterly) {
      put(headerRow, 36, 'TOTAL PER QUARTER');
      put(headerRow + 1, 36, 'INCIDENT'); put(headerRow + 1, 37, 'PATIENTS');
    } else {
      put(headerRow, 36, 'TOTAL INCIDENTS BY MONTH'); put(headerRow, 37, 'TOTAL PATIENTS BY MONTH');
    }
    periods.forEach((period, index) => {
      const row = headerRow + 2 + index;
      const year = period.key.slice(0, 4);
      const quarter = Number(period.key.slice(-1));
      const label = quarterly ? `${['1st', '2nd', '3rd', '4th'][quarter - 1]} Quarter`
        : new Date(`${period.key}-01T00:00:00Z`).toLocaleString('en-PH', { month: 'long', timeZone: 'UTC' }).toUpperCase();
      put(row, 2, `${label}${multipleYears ? ` ${year}` : ''}`);
      if (!period.included) return;
      MDRRMO_TALLY_CATEGORIES.forEach((category, categoryIndex) => {
        const column = 3 + categoryIndex * 4;
        const cell = period.categories[category.key];
        [cell.incidents, cell.incidentRank, patientValue(cell), cell.patientRank ?? ''].forEach((value, offset) => put(row, column + offset, value));
      });
      const cells = total(Object.values(period.categories));
      put(row, 36, cells.incidents); put(row, 37, patientValue(cells));
    });
    const totalRow = headerRow + 2 + periods.length;
    const included = periods.filter(period => period.included);
    put(totalRow, 2, 'TOTAL');
    MDRRMO_TALLY_CATEGORIES.forEach((category, index) => {
      const cells = total(included.map(period => period.categories[category.key]));
      put(totalRow, 3 + index * 4, cells.incidents); put(totalRow, 5 + index * 4, patientValue(cells));
    });
    const cells = total(included.flatMap(period => Object.values(period.categories)));
    put(totalRow, 36, cells.incidents); put(totalRow, 37, patientValue(cells));
    return totalRow;
  };
  const monthly = buildTallyDisplayPeriods(data, 'month');
  const monthlyEnd = block(10, monthly, false);
  const quarterlyEnd = block(monthlyEnd + 3, buildTallyDisplayPeriods(data, 'quarter'), true);
  const records = [...new Map(data.records.map(record => [record.id, record])).values()].filter(record => {
    const date = tallyReceivedDate(record.reportedAt); return date >= data.fromDate && date <= data.toDate;
  });
  const unclassified = records.filter(record => !record.category);
  const notes = [
    'Blank calendar periods are outside the selected dates. Zero means no published activity within a selected period.',
    'Rank compares the selected periods for each category; it is not an urgency rating. Earlier periods win ties.',
    'Not recorded means no patient count was supplied. Known marks a partial patient total; incomplete patient totals are not ranked.',
    `Unclassified published reports: ${unclassified.length}. Excluded from the eight category totals.${unclassified.length ? ` References: ${unclassified.map(record => record.reference).join(', ')}.` : ''}`,
    `Explicit non-emergency or standby reports excluded: ${data.excludedNonEmergency}. Routine services are outside this emergency tally.`,
    `Disaster assessments without an emergency tally category excluded: ${data.excludedDisaster ?? 0}.`,
    'CSV contains the main tally grid as plain cells. Excel format also includes worksheet formatting and supporting sheets.',
  ];
  notes.forEach((note, index) => put(quarterlyEnd + 2 + index, 2, note));
  const escape = (value: CsvValue): string => {
    if (typeof value === 'number') return String(value);
    let text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
    // Quotes preserve CSV structure; the prefix also prevents spreadsheet formula execution.
    if (/^[\s\uFEFF]*[=+\-@]/.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return Buffer.from(`\uFEFF${rows.map(row => row.map(escape).join(',')).join('\r\n')}\r\n`, 'utf8');
}
