import { describe, expect, it } from 'vitest';
import Papa from 'papaparse';
import { createMdrrmoTallyCsv } from '../../main/mdrrmoTallyCsv';
import { MDRRMO_TALLY_CATEGORIES, type MdrrmoTallyData, type MdrrmoTallyRecord } from '../../shared/mdrrmoTally';

const record = (id: string, category: MdrrmoTallyRecord['category'], patients: number | null, reportedAt = '2026-01-10T00:00:00Z'): MdrrmoTallyRecord => ({
  id, reference: `INC-${id}`, category, patients, reportedAt, publishedAt: '2026-02-01T00:00:00Z', stationName: 'MDRRMO Daet', issues: [],
});
const data = (records: MdrrmoTallyRecord[] = []): MdrrmoTallyData => ({ fromDate: '2026-01-01', toDate: '2026-12-31',
  scopeLabel: 'MDRRMO Daet', generatedAt: '2026-01-31T00:00:00Z', excludedNonEmergency: 2, records });
const parse = (input: MdrrmoTallyData) => Papa.parse<string[]>(createMdrrmoTallyCsv(input).toString('utf8')).data;

describe('MDRRMO main tally CSV', () => {
  it('has UTF-8 BOM and the template letterhead, exact eight groups, monthly/quarterly cells and totals', () => {
    const input = data(MDRRMO_TALLY_CATEGORIES.map((category, index) => record(String(index), category.key, index)));
    const bytes = createMdrrmoTallyCsv(input);
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const rows = parse(input);
    expect(rows[0][10]).toBe('Republic of the Philippines');
    expect(rows[1][10]).toBe('Province of Camarines Norte');
    expect(rows[2][10]).toBe('MDRRMO Daet');
    expect(rows[3][10]).toBe('MUNICIPAL DISASTER RISK REDUCTION MANAGEMENT OFFICE');
    expect(rows[5][10]).toBe('OPERATION AND WARNING DIVISION');
    expect(rows[8][1]).toContain('Published final reports only');
    expect(rows[8][1]).toContain('Report received date (Philippine time)');
    MDRRMO_TALLY_CATEGORIES.forEach((category, index) => {
      const column = 2 + index * 4;
      expect(rows[9][column]).toBe(category.label);
      expect(rows[26][column]).toBe(category.label);
      expect(rows[10].slice(column, column + 4)).toEqual(['INCIDENTS', 'RANK', 'PATIENTS', 'RANK']);
      expect(rows[11][column]).toBe('1');
      expect(rows[11][column + 2]).toBe(String(index));
      expect(rows[23][column]).toBe('1');
    });
    expect(rows[11][1]).toBe('JANUARY');
    expect(rows[22][1]).toBe('DECEMBER');
    expect(rows[28][1]).toBe('1st Quarter');
    expect(rows[31][1]).toBe('4th Quarter');
    expect(rows[11].slice(35)).toEqual(['8', '28']);
    expect(rows[23].slice(35)).toEqual(['8', '28']);
    expect(rows[32].slice(35)).toEqual(['8', '28']);
    expect(rows.slice(0, -1).every(row => row.length === 37)).toBe(true);
    expect(rows[11][3]).not.toContain('RANK(');
  });

  it('keeps out-of-window calendar cells blank while selected zero activity remains a recorded zero', () => {
    const rows = parse({ ...data(), fromDate: '2026-06-15', toDate: '2026-06-20' });
    expect(rows[11][1]).toBe('JANUARY');
    expect(rows[11].slice(2).every(value => value === '')).toBe(true);
    expect(rows[16][1]).toBe('JUNE');
    expect(rows[16].slice(2, 6)).toEqual(['0', '1', '0', '1']);
    expect(rows[16].slice(35)).toEqual(['0', '0']);
    expect(rows[17][1]).toBe('JULY');
    expect(rows[17].slice(2).every(value => value === '')).toBe(true);
    expect(rows[28].slice(2).every(value => value === '')).toBe(true);
    expect(rows[29].slice(2, 6)).toEqual(['0', '1', '0', '1']);
  });

  it('preserves known-zero, partial and missing patients, deduplicates records and excludes uncategorized patients from totals', () => {
    const first = record('one', 'medical_attention', 0);
    const input = data([first, first, record('two', 'medical_attention', null), record('three', 'drowning_incident', null), record('unknown', null, 100)]);
    const rows = parse(input);
    expect(rows[11][6]).toBe('2');
    expect(rows[11][8]).toBe('0 known');
    expect(rows[11][9]).toBe('');
    expect(rows[11][20]).toBe('Not recorded');
    expect(rows[11].slice(35)).toEqual(['3', '0 known']);
    expect(rows[23].slice(35)).toEqual(['3', '0 known']);
    expect(rows.flat().find(value => value.startsWith('Unclassified published reports:'))).toContain('INC-unknown');
    expect(rows.flat().find(value => value.startsWith('Explicit non-emergency'))).toContain('2');
  });

  it('quotes commas, newlines, and double quotes and guards spreadsheet formulas in source station labels', () => {
    for (const label of ['=1+1', '+SUM(A1:A2)', '-2+3', '@SUM(A1)', '\t=HYPERLINK("example","x")', ' \r\n=1']) {
      const rows = parse({ ...data(), scopeLabel: label });
      expect(rows[2][10]).toBe(`'${label}`);
      expect(rows[2]).toHaveLength(37);
    }
    const label = 'MDRRMO, "Daet"\nStation';
    const bytes = createMdrrmoTallyCsv({ ...data(), scopeLabel: label });
    expect(bytes.toString('utf8')).toContain('"MDRRMO, ""Daet""\nStation"');
    expect(parse({ ...data(), scopeLabel: label })[2][10]).toBe(label);
  });

  it('includes years in calendar labels only for a multi-year export and keeps ranks scoped to selected periods', () => {
    const rows = parse({ ...data([record('end', 'fire_incident', 1, '2026-12-31T03:00:00Z')]), fromDate: '2026-12-31', toDate: '2027-01-01' });
    expect(rows[11][1]).toBe('JANUARY 2026');
    expect(rows[22][1]).toBe('DECEMBER 2026');
    expect(rows[23][1]).toBe('JANUARY 2027');
    expect(rows[22].slice(26, 30)).toEqual(['1', '1', '1', '1']);
    expect(rows[23].slice(26, 30)).toEqual(['0', '2', '0', '2']);
    expect(rows[43][1]).toBe('4th Quarter 2026');
    expect(rows[44][1]).toBe('1st Quarter 2027');
  });
});
