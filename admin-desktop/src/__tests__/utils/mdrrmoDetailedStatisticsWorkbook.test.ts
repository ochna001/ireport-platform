import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { readFile } from 'fs/promises';
import { resolve } from 'path';
import ExcelJS from 'exceljs';
import Papa from 'papaparse';
import { createMdrrmoDetailedStatisticsWorkbook, createMdrrmoDetailedStatisticsCsv } from '../../main/mdrrmoDetailedStatisticsWorkbook';
import type { MdrrmoTallyData, MdrrmoTallyRecord } from '../../shared/mdrrmoTally';

const record = (id: string, overrides: Partial<MdrrmoTallyRecord> = {}): MdrrmoTallyRecord => ({
  id, reference: `SECRET_REFERENCE-${id}`, reportedAt: '2026-06-15T00:00:00Z', publishedAt: '2026-06-16T00:00:00Z',
  stationName: 'Example station', category: 'medical_attention', patients: 2, issues: ['SECRET_CLINICAL_NOTE'],
  statistics: { timeOfCall: '14:30', areaType: 'Urban', facilityType: 'Hospital', transportOutcome: null,
    patientDemographics: [{ ageYears: 0, sex: 'Male' }, { ageYears: 25, sex: 'Female' }] }, ...overrides,
});
const data = (records: MdrrmoTallyRecord[], overrides: Partial<MdrrmoTallyData> = {}): MdrrmoTallyData => ({
  fromDate: '2026-06-01', toDate: '2026-06-30', scopeLabel: 'MDRRMO Daet', generatedAt: '2026-07-01T00:00:00Z', records, excludedNonEmergency: 0, ...overrides,
});
const open = async (input: MdrrmoTallyData) => {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Uint8Array.from(await createMdrrmoDetailedStatisticsWorkbook(input)).buffer);
  return book;
};
const cellPattern = /<c\b([^>]*?\br="([A-Z]+\d+)"[^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
const structure = (xml: string) => xml.replace(cellPattern, (_, attrs: string) => `<c${attrs.replace(/\s+t="[^"]*"/g, '')}/>`);

describe('original MDRRMO workbook template export', () => {
  it('preserves every original ZIP part except worksheet cell values, including all formatting, objects, merges and dimensions', async () => {
    const original = await JSZip.loadAsync(await readFile(resolve('src/main/data/Tally_Ireport_Mdrrmo.xlsx')));
    const output = await JSZip.loadAsync(await createMdrrmoDetailedStatisticsWorkbook(data([record('one')])));
    const originalFiles = Object.keys(original.files).filter(name => !original.files[name].dir);
    expect(Object.keys(output.files).filter(name => !output.files[name].dir)).toEqual(originalFiles);
    for (const name of originalFiles) {
      if (/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) {
        expect(structure(await output.file(name)!.async('string')), name).toBe(structure(await original.file(name)!.async('string')));
      } else {
        expect(await output.file(name)!.async('uint8array'), name).toEqual(await original.file(name)!.async('uint8array'));
      }
    }
  }, 20000);

  it('retains the original five sheets and every A:MA quarter column and header', async () => {
    const book = await open(data([record('one')]));
    expect(book.worksheets.map(sheet => sheet.name)).toEqual(['TALLY', '1Q', '2Q', '3Q', '4Q']);
    for (const name of ['1Q', '2Q', '3Q', '4Q']) {
      const sheet = book.getWorksheet(name)!;
      expect(sheet.columnCount).toBe(339);
      expect(sheet.getCell('GN10').value).toBe('WOUND CARE');
      expect(sheet.getCell('FT10').value).toBe('TRIAGE COLOR TAGGING');
      expect(sheet.getCell('LR10').value).toContain('BODY PARTS');
      expect(sheet.getCell('GR14').value).toBe(0); // Original numeric age-label placeholders are preserved.
    }
  });

  it('fills the received-month tally and quarter tally without copying records across dates or counting duplicates', async () => {
    const one = record('one');
    const book = await open(data([one, one, record('before', { reportedAt: '2026-05-31T15:59:59Z' }), record('after', { reportedAt: '2026-06-30T16:00:00Z' })]));
    expect(book.getWorksheet('TALLY')!.getCell('G17').value).toBe(1);
    expect(book.getWorksheet('TALLY')!.getCell('I17').value).toBe(2);
    expect(book.getWorksheet('2Q')!.getCell('G14').value).toBe(1);
    expect(book.getWorksheet('2Q')!.getCell('I14').value).toBe(2);
    expect(book.getWorksheet('2Q')!.getCell('AJ15').value).toBe(1);
  });

  it('fills supported detailed cells and retains unsupported cells as missing rather than zero', async () => {
    const book = await open(data([record('one')]));
    const sheet = book.getWorksheet('2Q')!;
    expect(sheet.getCell('AQ27').value).toBe(1);
    expect(sheet.getCell('AR27').value).toBe(2);
    expect(sheet.getCell('IO14').value).toBe(1);
    expect(sheet.getCell('IO15').value).toBe(1);
    expect(sheet.getCell('CH12').value).toBeNull();
    expect(sheet.getCell('FT13').value).not.toBe(0); // No triage colour is inferred.
    expect(sheet.getCell('GS14').value).toBeNull(); // Broken exact-age row labels do not get guessed ages.
  });

  it('keeps unknown patient totals partial while preserving an explicitly recorded zero', async () => {
    const book = await open(data([record('zero', { patients: 0, statistics: undefined }), record('unknown', { patients: null, statistics: undefined })]));
    expect(book.getWorksheet('2Q')!.getCell('I14').value).toBe('≥0');
    expect(book.getWorksheet('2Q')!.getCell('IO14').value).toBe('≥0');
    expect(book.getWorksheet('2Q')!.getCell('IO15').value).toBe('≥0');
    const missing = await open(data([record('unknown', { patients: null, statistics: undefined })]));
    expect(missing.getWorksheet('2Q')!.getCell('I14').value).toBeNull();
  });

  it('blanks inactive quarter count cells while keeping original labels and objects', async () => {
    const book = await open(data([record('one')]));
    const sheet = book.getWorksheet('1Q')!;
    expect(sheet.getCell('AN13').value).toBeNull();
    expect(sheet.getCell('G12').value).toBeNull();
    expect(sheet.getCell('GR14').value).toBe(0);
    expect(sheet.getCell('B12').value).toBe('JANUARY');
  });

  it('rejects ranges that cannot fit the original single-year workbook', async () => {
    await expect(createMdrrmoDetailedStatisticsWorkbook(data([], { fromDate: '2026-12-01', toDate: '2027-01-31' }))).rejects.toThrow('one calendar year');
  });

  it('exports all original columns as uniform CSV rows with a sheet and row reference and no record identity or raw notes', async () => {
    const csv = await createMdrrmoDetailedStatisticsCsv(data([record('one')]));
    expect([...csv.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const parsed = Papa.parse<string[]>(csv.toString('utf8'), { skipEmptyLines: true });
    expect(parsed.errors).toEqual([]);
    expect(parsed.data[0].slice(0, 4)).toEqual(['Sheet', 'Row', 'A', 'B']);
    expect(parsed.data[0].at(-1)).toBe('MA');
    expect(parsed.data.every(row => row.length === 341)).toBe(true);
    expect(new Set(parsed.data.slice(1).map(row => row[0]))).toEqual(new Set(['TALLY', '1Q', '2Q', '3Q', '4Q']));
    expect(csv.toString('utf8')).not.toContain('SECRET_');
    const june = parsed.data.find(row => row[0] === '2Q' && row[1] === '14')!;
    expect(june[8]).toBe('1'); // Original G column, after Sheet and Row.
  });
});
