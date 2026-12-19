import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { createMdrrmoTallyWorkbook } from '../../main/mdrrmoTallyWorkbook';
import { buildTallyDisplayPeriods, buildTallyPeriods, MDRRMO_TALLY_CATEGORIES, validateTallyRequest, type MdrrmoTallyData, type MdrrmoTallyRecord } from '../../shared/mdrrmoTally';

const record = (id: string, date: string, category: MdrrmoTallyRecord['category'], patients: number | null): MdrrmoTallyRecord => ({
  id, reference: `INC-${id}`, reportedAt: date, publishedAt: '2026-11-01T00:00:00Z',
  stationName: 'Example MDRRMO station', category, patients, issues: [],
});
const data = (records: MdrrmoTallyRecord[]): MdrrmoTallyData => ({
  fromDate: '2026-01-01', toDate: '2026-12-31', scopeLabel: 'Example MDRRMO station',
  generatedAt: '2026-10-25T12:00:00Z', records, excludedNonEmergency: 2,
});
const result = (cell: ExcelJS.Cell) => cell.type === ExcelJS.ValueType.Formula ? cell.result : cell.value;

describe('MDRRMO tally Excel output', () => {
  it('reproduces the reference category groups, subheaders, two blocks and totals, with traceable published records', async () => {
    const input = data([...MDRRMO_TALLY_CATEGORIES.map((category, index) => record(String(index), '2026-01-10T00:00:00Z', category.key, index)),
      record('october', '2026-10-10T00:00:00Z', 'fire_incident', 2)]);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Uint8Array.from(await createMdrrmoTallyWorkbook(input)).buffer);
    expect(book.worksheets.map(sheet => sheet.name)).toEqual(['TALLY', '1Q', '2Q', '3Q', '4Q', 'Incident register']);
    const sheet = book.getWorksheet('TALLY')!;
    expect(sheet.getCell('B9').value).toContain(input.scopeLabel);
    expect(sheet.getImages()).toHaveLength(0); // Daet letterhead assets do not identify another station.
    MDRRMO_TALLY_CATEGORIES.forEach((category, index) => {
      const column = 3 + index * 4;
      expect(sheet.getCell(10, column).value).toBe(category.label);
      expect(sheet.getCell(27, column).value).toBe(category.label);
      expect([0, 1, 2, 3].map(offset => sheet.getCell(11, column + offset).value)).toEqual(['INCIDENTS', 'RANK', 'PATIENTS', 'RANK']);
      expect(result(sheet.getCell(12, column))).toBe(1);
      expect(result(sheet.getCell(12, column + 2))).toBe(index);
    });
    expect(result(sheet.getCell('AJ12'))).toBe(8);
    expect(result(sheet.getCell('AK12'))).toBe(28);
    expect(result(sheet.getCell('AJ24'))).toBe(9);
    expect(result(sheet.getCell('AK24'))).toBe(30);
    expect(result(sheet.getCell('AJ29'))).toBe(8);
    expect(result(sheet.getCell('AJ32'))).toBe(1);
    expect(result(sheet.getCell('AJ33'))).toBe(9);
    expect(sheet.getCell('B10').isMerged).toBe(true);
    expect(sheet.getCell('C10').isMerged).toBe(true);
    expect(sheet.getCell('C12').formula).toContain('COUNTIFS');
    expect(sheet.getCell('AJ24').formula).toBe('SUM(AJ12:AJ23)');
    const firstQuarter = book.getWorksheet('1Q')!;
    expect(firstQuarter.getCell('C10').value).toBe('VEHICULAR ACCIDENT');
    expect(firstQuarter.getCell('C11').value).toBe('INCIDENTS');
    expect(result(firstQuarter.getCell('AJ15'))).toBe(8);
    expect(result(firstQuarter.getCell('AK15'))).toBe(28);
    expect(result(firstQuarter.getCell('AC15'))).toBe(6); // October's fire patients belong only to 4Q.
    expect(firstQuarter.getCell('AK15').formula).toMatch(/SUM\(AK12:AK14\)|DATE\(2026,1,1\)/);
    expect(firstQuarter.getCell('AC15').formula).toMatch(/SUM\(AC12:AC14\)|DATE\(2026,1,1\)/);
    expect([12, 13, 14].map(row => result(firstQuarter.getCell(row, 4)))).toEqual([1, 2, 3]);
    expect(result(book.getWorksheet('2Q')!.getCell('D12'))).toBe(1); // April ranks within its own three-month table.
    expect(book.getWorksheet('2Q')!.getCell('D12').formula).toContain('C$12:C$14');
    expect(result(book.getWorksheet('4Q')!.getCell('AK15'))).toBe(2);
    expect(book.getWorksheet('Incident register')!.rowCount).toBe(14);
  });

  it('uses Philippine calendar boundaries, deduplicates incidents and retains uncategorized records without inflating Special Cases', async () => {
    const same = record('same', '2025-12-31T16:00:00Z', 'fire_incident', 2);
    const input = data([same, same, record('unknown', '2026-02-01T00:00:00Z', null, 7), record('outside', '2026-12-31T16:00:00Z', 'fire_incident', 4)]);
    const periods = buildTallyPeriods(input, 'month');
    expect(periods[0].categories.fire_incident.incidents).toBe(1);
    expect(periods[1].uncategorized).toBe(1);
    expect(periods.reduce((sum, period) => sum + period.categories.special_cases.incidents, 0)).toBe(0);
    const book = new ExcelJS.Workbook(); await book.xlsx.load(Uint8Array.from(await createMdrrmoTallyWorkbook(input)).buffer);
    const sheet = book.getWorksheet('TALLY')!;
    expect(result(sheet.getCell('AJ24'))).toBe(1);
    expect(result(sheet.getCell('AK24'))).toBe(2);
    expect(Array.from({ length: 12 }, (_, index) => String(sheet.getCell(35 + index, 2).value ?? '')).join(' '))
      .toMatch(/1 published report\(s\) need a tally category|Unclassified published reports: 1/);
    expect(book.getWorksheet('Incident register')!.rowCount).toBe(7);
  });

  it('keeps missing patient totals distinct from recorded zero and leaves incomparable patient ranks blank', async () => {
    const input = data([record('one', '2026-01-10T00:00:00Z', 'medical_attention', 3),
      record('two', '2026-01-11T00:00:00Z', 'medical_attention', null), record('zero', '2026-02-10T00:00:00Z', 'medical_attention', 0),
      record('all-unknown', '2026-03-10T00:00:00Z', 'fire_incident', null)]);
    const book = new ExcelJS.Workbook(); await book.xlsx.load(Uint8Array.from(await createMdrrmoTallyWorkbook(input)).buffer);
    const sheet = book.getWorksheet('TALLY')!;
    expect(result(sheet.getCell('I12'))).toBe('3 known');
    expect(result(sheet.getCell('I13'))).toBe(0);
    expect(result(sheet.getCell('J12')) ?? '').toBe('');
    expect(result(sheet.getCell('J13')) ?? '').toBe('');
    expect(result(sheet.getCell('AC14'))).toBe('Not recorded');
    expect(result(sheet.getCell('AC24'))).toBe('Not recorded');
    expect(result(sheet.getCell('AK24'))).toBe('3 known');
    expect(book.getWorksheet('Incident register')!.getCell('F7').value).toBe('Not recorded');
    expect(sheet.getCell('I12').formula).toContain('"Not recorded"');
  });

  it('ranks counts across periods with chronological tie breaking, not across incident categories', () => {
    const periods = buildTallyPeriods({ ...data([record('a', '2026-02-10T00:00:00Z', 'fire_incident', 1), record('b', '2026-03-10T00:00:00Z', 'fire_incident', 1)]), toDate: '2026-03-31' }, 'month');
    expect(periods.map(period => period.categories.fire_incident.incidentRank)).toEqual([3, 1, 2]);
    expect(periods.map(period => period.categories.drowning_incident.incidentRank)).toEqual([1, 2, 3]);
  });

  it('keeps the calendar frame while separating selected zero activity from out-of-scope periods', () => {
    const input = { ...data([]), fromDate: '2026-10-10', toDate: '2026-10-20' };
    const months = buildTallyDisplayPeriods(input, 'month');
    expect(months).toHaveLength(12);
    expect(months.filter(period => period.included).map(period => period.key)).toEqual(['2026-10']);
    expect(months[9].categories.fire_incident.incidents).toBe(0);
    expect(months[9].categories.fire_incident.incidentRank).toBe(1);
    const quarters = buildTallyDisplayPeriods(input, 'quarter');
    expect(quarters.map(period => period.included)).toEqual([false, false, false, true]);
    expect(quarters[3].categories.fire_incident.incidents).toBe(0);
  });

  it('exports a partial October selection with January–September and November–December blank', async () => {
    const input = { ...data([
      record('before', '2026-10-01T00:00:00Z', 'fire_incident', 9),
      record('included', '2026-10-15T00:00:00Z', 'fire_incident', 2),
      record('after', '2026-10-25T00:00:00Z', 'fire_incident', 8),
    ]), fromDate: '2026-10-10', toDate: '2026-10-20' };
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Uint8Array.from(await createMdrrmoTallyWorkbook(input)).buffer);
    const sheet = book.getWorksheet('TALLY')!;
    for (const row of [12, 13, 14, 15, 16, 17, 18, 19, 20, 22, 23]) {
      expect(result(sheet.getCell(row, 27)) ?? '').toBe('');
      expect(result(sheet.getCell(row, 36)) ?? '').toBe('');
    }
    expect(result(sheet.getCell('AA21'))).toBe(1);
    expect(result(sheet.getCell('AC21'))).toBe(2);
    expect(result(sheet.getCell('C21'))).toBe(0); // Selected, with no vehicular incidents.
    expect(result(sheet.getCell('AJ24'))).toBe(1);
    expect(result(sheet.getCell('AK24'))).toBe(2);
    for (const row of [29, 30, 31]) expect(result(sheet.getCell(row, 36)) ?? '').toBe('');
    expect(result(sheet.getCell('AJ32'))).toBe(1);
    const fourthQuarter = book.getWorksheet('4Q')!;
    expect(result(fourthQuarter.getCell('AJ12'))).toBe(1);
    expect(result(fourthQuarter.getCell('AJ13')) ?? '').toBe('');
    expect(result(fourthQuarter.getCell('AJ14')) ?? '').toBe('');
    expect(result(fourthQuarter.getCell('AJ15'))).toBe(1);
    expect(result(fourthQuarter.getCell('AK15'))).toBe(2);
    expect(book.getWorksheet('Incident register')!.rowCount).toBe(6);
  });

  it('rejects impossible or reversed dates while permitting leap-day and zero-activity reports', async () => {
    expect(() => validateTallyRequest({ fromDate: '2026-02-29', toDate: '2026-03-01' })).toThrow('valid');
    expect(() => validateTallyRequest({ fromDate: '9999-12-01', toDate: '9999-12-31' })).toThrow('2100');
    expect(() => validateTallyRequest({ fromDate: '2026-03-02', toDate: '2026-03-01' })).toThrow('end date');
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Uint8Array.from(await createMdrrmoTallyWorkbook({ ...data([]), fromDate: '2024-02-29', toDate: '2024-02-29' })).buffer);
    expect(result(book.getWorksheet('TALLY')!.getCell('AJ13'))).toBe(0);
    expect(result(book.getWorksheet('TALLY')!.getCell('AJ12')) ?? '').toBe('');
  });
});
