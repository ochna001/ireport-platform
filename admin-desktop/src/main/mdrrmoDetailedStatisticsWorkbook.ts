import JSZip from 'jszip';
import { readFile } from 'fs/promises';
import { join } from 'path';
import { buildTallyDisplayPeriods, buildTallyPeriods, MDRRMO_TALLY_CATEGORIES, tallyReceivedDate, validateTallyRequest,
  type MdrrmoTallyData, type TallyDisplayPeriod } from '../shared/mdrrmoTally';
import { detailedTemplateValues } from './mdrrmoTemplateDetailedCells';

type Value = string | number | null;
type Values = Record<string, Value>;
const sheets = ['TALLY', '1Q', '2Q', '3Q', '4Q'] as const;
const cellPattern = /<c\b([^>]*?\br="([A-Z]+\d+)"[^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
const escapeXml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const decodeXml = (value: string) => value.replace(/&#x([\da-f]+);|&#(\d+);|&(amp|lt|gt|quot|apos);/gi,
  (_, hex, decimal, name) => hex ? String.fromCodePoint(parseInt(hex, 16)) : decimal ? String.fromCodePoint(Number(decimal))
    : (({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[String(name).toLowerCase()] || ''));
const columnNumber = (letters: string) => [...letters].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0);
const columnName = (value: number): string => value ? columnName(Math.floor((value - 1) / 26)) + String.fromCharCode(65 + (value - 1) % 26) : '';
const patientValue = (known: number, unknown: number, incidents: number): Value => unknown
  ? unknown === incidents ? 'Not recorded' : `${known} known` : known;

function requestData(input: MdrrmoTallyData): MdrrmoTallyData {
  validateTallyRequest(input);
  if (input.fromDate.slice(0, 4) !== input.toDate.slice(0, 4)) {
    throw new Error('The MDRRMO template contains one year. Choose dates within one calendar year for this export.');
  }
  const records = [...new Map(input.records.map(record => [record.id, record])).values()].filter(record => {
    const date = tallyReceivedDate(record.reportedAt); return date >= input.fromDate && date <= input.toDate;
  });
  return { ...input, records };
}

function mainTable(values: Values, periods: TallyDisplayPeriod[], first: number): void {
  periods.forEach((period, index) => {
    const row = first + index;
    const cells = Object.values(period.categories);
    MDRRMO_TALLY_CATEGORIES.forEach((category, categoryIndex) => {
      const column = 3 + categoryIndex * 4;
      const cell = period.categories[category.key];
      [cell.incidents, cell.incidentRank, patientValue(cell.patients, cell.unknownPatients, cell.incidents), cell.patientRank]
        .forEach((value, offset) => { values[`${columnName(column + offset)}${row}`] = period.included ? value : null; });
    });
    values[`AJ${row}`] = period.included ? cells.reduce((sum, cell) => sum + cell.incidents, 0) : null;
    values[`AK${row}`] = period.included ? patientValue(cells.reduce((sum, cell) => sum + cell.patients, 0),
      cells.reduce((sum, cell) => sum + cell.unknownPatients, 0), cells.reduce((sum, cell) => sum + cell.incidents, 0)) : null;
  });
  const totalRow = first + periods.length;
  const included = periods.filter(period => period.included);
  MDRRMO_TALLY_CATEGORIES.forEach((category, categoryIndex) => {
    const cells = included.map(period => period.categories[category.key]);
    const column = 3 + categoryIndex * 4;
    values[`${columnName(column)}${totalRow}`] = included.length ? cells.reduce((sum, cell) => sum + cell.incidents, 0) : null;
    values[`${columnName(column + 1)}${totalRow}`] = null;
    values[`${columnName(column + 2)}${totalRow}`] = included.length ? patientValue(cells.reduce((sum, cell) => sum + cell.patients, 0),
      cells.reduce((sum, cell) => sum + cell.unknownPatients, 0), cells.reduce((sum, cell) => sum + cell.incidents, 0)) : null;
    values[`${columnName(column + 3)}${totalRow}`] = null;
  });
  const all = included.flatMap(period => Object.values(period.categories));
  values[`AJ${totalRow}`] = included.length ? all.reduce((sum, cell) => sum + cell.incidents, 0) : null;
  values[`AK${totalRow}`] = included.length ? patientValue(all.reduce((sum, cell) => sum + cell.patients, 0),
    all.reduce((sum, cell) => sum + cell.unknownPatients, 0), all.reduce((sum, cell) => sum + cell.incidents, 0)) : null;
}

/** Change only cell values. Original columns, merges, images, styles and print settings stay intact. */
function patchCells(xml: string, values: Values): string {
  return xml.replace(cellPattern, (original, attributes: string, address: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, address)) return original;
    const style = attributes.replace(/\s+t="[^"]*"/g, '');
    const raw = values[address];
    // Keep unavailable values blank and partial counts compact in the original narrow columns.
    const value = raw === 'Not recorded' ? null : typeof raw === 'string' && /^\d+ known$/.test(raw) ? `≥${raw.split(' ')[0]}` : raw;
    return value === null ? `<c${style}/>` : typeof value === 'number'
      ? `<c${style} t="n"><v>${value}</v></c>`
      : `<c${style} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
  });
}

async function prepare(input: MdrrmoTallyData): Promise<{ zip: JSZip; xml: string[] }> {
  const data = requestData(input);
  const zip = await JSZip.loadAsync(await readFile(join(__dirname, 'data', 'Tally_Ireport_Mdrrmo.xlsx')));
  const monthly = buildTallyDisplayPeriods(data, 'month');
  const quarterly = buildTallyDisplayPeriods(data, 'quarter');
  const result: string[] = [];
  for (let index = 0; index < sheets.length; index++) {
    const path = `xl/worksheets/sheet${index + 1}.xml`;
    const entry = zip.file(path);
    if (!entry) throw new Error('The bundled MDRRMO workbook template is incomplete.');
    const xml = await entry.async('string');
    const values: Values = {};
    if (index === 0) {
      mainTable(values, monthly, 12);
      mainTable(values, quarterly, 29);
    } else {
      let months = monthly.filter(period => Math.ceil(Number(period.key.slice(5)) / 3) === index);
      const selected = months.some(period => period.included);
      if (selected) {
        const year = Number(data.fromDate.slice(0, 4));
        const start = `${year}-${String((index - 1) * 3 + 1).padStart(2, '0')}-01`;
        const end = new Date(Date.UTC(year, index * 3, 0)).toISOString().slice(0, 10);
        const local = new Map(buildTallyPeriods({ ...data, fromDate: data.fromDate > start ? data.fromDate : start,
          toDate: data.toDate < end ? data.toDate : end }, 'month').map(period => [period.key, period]));
        months = months.map(period => ({ ...(local.get(period.key) || period), included: period.included }));
      }
      // Original zero placeholders are not evidence of zero activity. Preserve numeric age labels.
      for (const match of xml.matchAll(cellPattern)) {
        const address = match[2], attributes = match[1], body = match[3] || '';
        const parts = /^([A-Z]+)(\d+)$/.exec(address)!;
        const row = Number(parts[2]);
        if (columnNumber(parts[1]) > 37 && row >= 10 && !(parts[1] === 'GR' && row >= 14 && row <= 112)
          && !/\bt="(?:s|inlineStr|b|e)"/.test(attributes) && /<v>-?\d+(?:\.\d+)?<\/v>/.test(body)) {
          values[address] = selected ? 'Not recorded' : null;
        }
      }
      if (selected) {
        const records = data.records.filter(record => Math.ceil(Number(tallyReceivedDate(record.reportedAt).slice(5, 7)) / 3) === index);
        Object.assign(values, detailedTemplateValues(records));
      }
      mainTable(values, months, 12);
    }
    const updated = patchCells(xml, values);
    zip.file(path, updated);
    result.push(updated);
  }
  return { zip, xml: result };
}

export async function createMdrrmoDetailedStatisticsWorkbook(data: MdrrmoTallyData): Promise<Buffer> {
  const { zip } = await prepare(data);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

function csvCell(value: string | number): string {
  if (typeof value === 'number') return String(value);
  let text = value;
  if (/^[\s\uFEFF]*[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** CSV carries every original cell column; Excel is the format that retains the workbook layout. */
export async function createMdrrmoDetailedStatisticsCsv(data: MdrrmoTallyData): Promise<Buffer> {
  const { zip, xml } = await prepare(data);
  const shared = await zip.file('xl/sharedStrings.xml')?.async('string') || '';
  const strings = [...shared.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map(match =>
    [...match[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(text => decodeXml(text[1])).join(''));
  const maxColumns = 339;
  const rows: (string | number)[][] = [['Sheet', 'Row', ...Array.from({ length: maxColumns }, (_, index) => columnName(index + 1))]];
  xml.forEach((source, index) => {
    const cells = new Map<number, (string | number)[]>();
    let lastRow = 0;
    for (const match of source.matchAll(cellPattern)) {
      const address = /^([A-Z]+)(\d+)$/.exec(match[2])!;
      const column = columnNumber(address[1]), row = Number(address[2]), body = match[3] || '';
      if (column > maxColumns) continue;
      lastRow = Math.max(lastRow, row);
      if (!cells.has(row)) cells.set(row, Array<string | number>(maxColumns).fill(''));
      const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      const value = /\bt="s"/.test(match[1]) ? strings[Number(raw)] || '' : /\bt="inlineStr"/.test(match[1])
        ? [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(text => decodeXml(text[1])).join('')
        : raw !== undefined && Number.isFinite(Number(raw)) ? Number(raw) : raw ? decodeXml(raw) : '';
      cells.get(row)![column - 1] = value;
    }
    for (let row = 1; row <= lastRow; row++) rows.push([sheets[index], row, ...(cells.get(row) || Array(maxColumns).fill(''))]);
  });
  return Buffer.from(`\uFEFF${rows.map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`, 'utf8');
}
