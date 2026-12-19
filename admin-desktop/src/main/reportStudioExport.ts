import ExcelJS from 'exceljs';
import { reportTable, selectedStudioTables, supportingColumns, type StudioData, type ReportTemplate, type StudioTable, type StudioExportOptions } from '../shared/reportStudio';
import { reportTitle, reportTableLabel, reportSheetLabel, reportHeadingLabel } from '../shared/reportLabels';

const palette = { ink: 'FF172B4D', muted: 'FF526174', line: 'FFCBD5E1', header: 'FFE9EEF4', section: 'FFF3F5F7', total: 'FFF0F4F8' };
const border: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: palette.line } },
  bottom: { style: 'thin', color: { argb: palette.line } },
  left: { style: 'thin', color: { argb: palette.line } },
  right: { style: 'thin', color: { argb: palette.line } },
};
const offices: Record<string, string> = {
  BFP: 'BUREAU OF FIRE PROTECTION',
  PNP: 'PHILIPPINE NATIONAL POLICE',
  MDRRMO: 'MUNICIPAL DISASTER RISK REDUCTION AND MANAGEMENT OFFICE',
  all: 'iREPORT INCIDENT REPORTS',
};
const supporting = (table: StudioTable) => ['Incident register', 'Data coverage'].includes(table.name);
const dateLabel = (date: string) => new Date(date + 'T00:00:00Z').toLocaleDateString('en-PH', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

function basisSummary(data: StudioData): string {
  const source = data.includeUnpublished
    ? 'Includes unpublished incidents (operational tally — excludes rejected).'
    : 'Includes published final reports only.';
  const basis = data.dateBasis === 'published'
    ? 'Dates refer to when the final report was published, in Philippine time.'
    : 'Dates refer to when the report was received, in Philippine time.';
  return `${source} ${basis}`;
}

export function studioCsv(data: StudioData, t: ReportTemplate, selection?: string | string[]) {
  const tables = Array.isArray(selection)
    ? selectedStudioTables(data, t, selection)
    : selection
      ? selectedStudioTables(data, t, [selection])
      : t.contentMode === 'grand_total'
        ? selectedStudioTables(data, t)
        : [{ name: t.layout === 'register' ? 'Incident register' : t.name, ...reportTable(data, t) }];
  const cell = (value: unknown) => {
    let s = String(value ?? '');
    if (/^\s*[=+@-]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const headers = (table: typeof tables[number]) => table.name === 'Incident register' ? table.headers : table.headers.map(reportHeadingLabel);
  const metadataRows: (string | number | null)[][] = [
    ['Report', reportTitle(t)],
    ['Scope', data.scope],
    ['Reporting period', `${data.fromDate} to ${data.toDate} (Philippine time)`],
    ['Date basis', data.dateBasis === 'published' ? 'Date published' : 'Date received'],
    ['Included records', data.includeUnpublished ? 'Published and unpublished (excludes rejected)' : 'Published final reports only'],
    [],
  ];
  const tableRows = tables.length === 1
    ? [headers(tables[0]), ...tables[0].rows]
    : tables.flatMap((table, i) => [...(i ? [[]] : []), [reportTableLabel(table.name)], headers(table), ...table.rows]);
  return Buffer.from('\ufeff' + [...metadataRows, ...tableRows].map(row => row.map(cell).join(',')).join('\r\n'), 'utf8');
}

/** Snapshot export. The original MDRRMO-template writer remains separate and unchanged. */
export async function studioWorkbook(data: StudioData, t: ReportTemplate, options: StudioExportOptions = {}) {
  if (options.worksheetLayout !== undefined && !['combined', 'separate'].includes(options.worksheetLayout)) throw new Error('Choose a valid Excel layout.');
  const tables = selectedStudioTables(data, t, options.sheets);
  const title = reportTitle(t);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'iReport';
  wb.title = title;
  wb.subject = `${data.includeUnpublished ? 'Operational report' : 'Published final reports'} ${data.dateBasis === 'published' ? 'published' : 'received'} ${data.fromDate} to ${data.toDate}`;
  wb.created = Number.isFinite(Date.parse(data.generatedAt)) ? new Date(data.generatedAt) : new Date();
  const columns = supportingColumns(t);
  const label = (v: string) => v.slice(0, 32767);
  const merge = (ws: ExcelJS.Worksheet, row: number, last: number, value: string, size = 10, bold = false) => {
    ws.mergeCells(row, 2, row, last);
    const cell = ws.getCell(row, 2);
    cell.value = label(value);
    cell.font = { name: 'Arial', size, bold, color: { argb: palette.ink } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  };
  function startSheet(name: string, parts: StudioTable[]) {
    const maxColumns = Math.max(2, ...parts.map(part => part.headers.length)), last = maxColumns + 1;
    const ws = wb.addWorksheet(name, { views: [{ showGridLines: false }], pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.3, right: 0.3, top: 0.35, bottom: 0.35, header: 0.15, footer: 0.15 } } });
    ws.getColumn(1).width = 3;
    for (let col = 2; col <= last; col++) ws.getColumn(col).width = col === 2 ? 36 : 19;
    if (parts.length === 1 && parts[0].name === 'Incident register') parts[0].headers.forEach((heading, i) => { ws.getColumn(i + 2).width = /narrative|location|actions|outcome/i.test(heading) ? 42 : Math.min(28, Math.max(19, heading.length + 1)); });
    if (parts.length === 1 && parts[0].name === 'Data coverage') { ws.getColumn(2).width = 38; ws.getColumn(3).width = 25; ws.getColumn(4).width = 22; }
    if (parts.length === 1 && parts[0].name === 'Grand total') { ws.getColumn(2).width = 40; ws.getColumn(3).width = 22; }
    ws.getRow(1).height = 8;
    merge(ws, 2, last, offices[t.agency] || offices.all, 11, true); ws.getRow(2).height = 22;
    merge(ws, 3, last, data.scope); ws.getRow(3).height = Math.min(40, Math.max(18, Math.ceil(data.scope.length / 90) * 14));
    merge(ws, 4, last, title, 14, true); ws.getRow(4).height = title.length > 80 ? 38 : 26;
    merge(ws, 5, last, `Reporting period: ${dateLabel(data.fromDate)} to ${dateLabel(data.toDate)}`); ws.getRow(5).height = 20;
    merge(ws, 6, last, basisSummary(data), 9); ws.getRow(6).height = 17;
    merge(ws, 7, last, 'Blank = not recorded. 0 = recorded zero. ≥ = known minimum with missing values.', 9); ws.getRow(7).height = 17;
    ws.getCell(7, 2).font = { name: 'Arial', size: 9, italic: true, color: { argb: palette.muted } };
    for (let col = 2; col <= last; col++) ws.getCell(7, col).border = { bottom: { style: 'thin', color: { argb: palette.ink } } };
    ws.getRow(8).height = 10;
    ws.headerFooter.oddFooter = '&L' + name + '&RPage &P of &N';
    ws.pageSetup.printTitlesRow = '1:7';
    return { ws, last };
  }
  function addBlock(ws: ExcelJS.Worksheet, table: StudioTable, row: number, index: number) {
    const last = table.headers.length + 1;
    merge(ws, row, Math.max(3, last), `${index}. ${reportTableLabel(table.name)}`, 11, true);
    ws.getCell(row, 2).alignment = { horizontal: 'left', vertical: 'middle' };
    ws.getRow(row).height = 23;
    const header = row + 1;
    ws.getRow(header).height = 30;
    table.headers.forEach((text, i) => {
      const cell = ws.getCell(header, i + 2);
      cell.value = table.name === 'Incident register' ? text : reportHeadingLabel(text);
      cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: palette.ink } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: palette.header } };
      cell.border = border;
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    });
    table.rows.forEach((values, i) => {
      const current = header + 1 + i;
      const totalRow = String(values[0]).toLowerCase() === 'total' || table.name === 'Grand total';
      ws.getRow(current).height = Math.min(240, Math.max(21, ...values.map((value, j) => Math.ceil(String(value ?? '').length / Math.max(10, (ws.getColumn(j + 2).width || 19) - 2)) * 13 + 6)));
      values.forEach((value, j) => {
        const cell = ws.getCell(current, j + 2);
        cell.value = typeof value === 'string' ? label(value) : value;
        cell.font = { name: 'Arial', size: 10, bold: totalRow, color: { argb: palette.ink } };
        cell.border = border;
        cell.alignment = { horizontal: typeof value === 'number' || typeof value === 'string' && /^≥\d/.test(value) ? 'right' : 'left', vertical: 'middle', wrapText: true };
        if (totalRow || j === values.length - 1 && /total/i.test(table.headers[j])) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: palette.total } };
        if (typeof value === 'number') cell.numFmt = table.name !== 'Data coverage' && (/damage|PHP/i.test(table.headers[j]) || /damage.*PHP/i.test(String(values[0]))) ? '#,##0.00' : Number.isInteger(value) ? '#,##0' : '#,##0.00';
        if (table.name === 'Incident register' && typeof value === 'string' && ['received', 'published'].includes(columns[j]?.key)) {
          const parsed = new Date(value.replace(' ', 'T') + 'Z');
          if (Number.isFinite(parsed.getTime())) { cell.value = parsed; cell.numFmt = 'dd mmm yyyy hh:mm'; }
        }
      });
    });
    const end = header + table.rows.length;
    if (table.note) {
      const noteRow = end + 1;
      merge(ws, noteRow, Math.max(3, last), table.note, 9);
      ws.getCell(noteRow, 2).font = { name: 'Arial', size: 9, italic: true, color: { argb: palette.muted } };
      ws.getCell(noteRow, 2).alignment = { horizontal: 'left', vertical: 'top', wrapText: true };
      const capacity = table.headers.reduce((sum, _, i) => sum + (ws.getColumn(i + 2).width || 19), 0);
      ws.getRow(noteRow).height = Math.max(18, Math.ceil(table.note.length / Math.max(35, capacity)) * 13 + 4);
    }
    return end + 4;
  }
  function writeSheet(name: string, parts: StudioTable[]) {
    const { ws, last } = startSheet(name, parts);
    let row = 9;
    parts.forEach((table, index) => { row = addBlock(ws, table, row, index + 1); });
    ws.pageSetup.printArea = `A1:${ws.getColumn(last).letter}${row - 2}`;
    if (parts.length === 1) {
      ws.views = [{ state: 'frozen', xSplit: 2, ySplit: 10, showGridLines: false }];
      ws.pageSetup.printTitlesRow = '1:10';
      if (parts[0].name === 'Incident register') {
        ws.autoFilter = { from: { row: 10, column: 2 }, to: { row: Math.max(10, 10 + parts[0].rows.length), column: parts[0].headers.length + 1 } };
        if (parts[0].headers.length > 12) { ws.pageSetup.fitToPage = false; ws.pageSetup.scale = 85; ws.pageSetup.printTitlesColumn = 'A:B'; }
      }
    }
  }
  if (tables.length === 1 && tables[0].name === 'Grand total') {
    writeSheet('Grand total', tables);
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
  const summaries = tables.filter(table => !supporting(table));
  if (options.worksheetLayout === 'combined' && summaries.length) {
    writeSheet('Report', summaries);
    tables.filter(supporting).forEach(table => writeSheet(reportSheetLabel(table.name), [table]));
  } else {
    tables.forEach(table => writeSheet(reportSheetLabel(table.name), [table]));
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const escapeHtml = (value: unknown) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export function studioHtml(data: StudioData, t: ReportTemplate, options: StudioExportOptions = {}): string {
  const tables = selectedStudioTables(data, t, options.sheets);
  const office = offices[t.agency] || offices.all;
  const title = reportTitle(t);
  const sections = tables.map((table, index) => {
    const headerCells = table.headers
      .map(h => `<th>${escapeHtml(table.name === 'Incident register' ? h : reportHeadingLabel(h))}</th>`)
      .join('');
    const bodyRows = table.rows.map(values => {
      const isTotal = String(values[0]).toLowerCase() === 'total' || table.name === 'Grand total';
      const cells = values.map((val, colIdx) => {
        const numeric = typeof val === 'number' || (typeof val === 'string' && /^≥\d/.test(val));
        const formatted = typeof val === 'number'
          ? (table.name !== 'Data coverage' && (/damage|PHP/i.test(table.headers[colIdx]) || /damage.*PHP/i.test(String(values[0])))
            ? val.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
            : val.toLocaleString('en-PH'))
          : (val ?? '');
        return `<td class="${numeric ? 'num' : ''}">${escapeHtml(formatted)}</td>`;
      }).join('');
      return `<tr class="${isTotal ? 'total-row' : ''}">${cells}</tr>`;
    }).join('');
    return `<section class="block">
      <h2>${tables.length === 1 && table.name === 'Grand total' ? escapeHtml(reportTableLabel(table.name)) : `${index + 1}. ${escapeHtml(reportTableLabel(table.name))}`}</h2>
      <table><thead><tr>${headerCells}</tr></thead><tbody>${bodyRows}</tbody></table>
      ${table.note ? `<p class="note">${escapeHtml(table.note)}</p>` : ''}
    </section>`;
  }).join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: Arial, Helvetica, sans-serif; color: #172B4D; margin: 0; padding: 18px; font-size: 11px; }
  header { text-align: center; border-bottom: 1.5px solid #172B4D; padding-bottom: 10px; margin-bottom: 16px; }
  header .office { font-size: 12px; font-weight: 700; letter-spacing: 0.4px; }
  header .scope { font-size: 11px; margin-top: 3px; }
  header h1 { font-size: 16px; margin: 6px 0 4px; }
  header .meta { font-size: 10px; color: #526174; margin: 2px 0; }
  .block { margin-bottom: 18px; page-break-inside: avoid; }
  .block h2 { font-size: 12px; margin: 0 0 6px; color: #172B4D; }
  table { width: 100%; border-collapse: collapse; table-layout: auto; }
  th, td { border: 1px solid #CBD5E1; padding: 5px 7px; vertical-align: middle; word-break: break-word; }
  th { background: #E9EEF4; font-weight: 700; text-align: center; }
  td.num { text-align: right; font-variant-numeric: tabular-nums; }
  tr.total-row td { background: #F0F4F8; font-weight: 700; }
  .note { font-size: 9.5px; color: #526174; font-style: italic; margin: 5px 0 0; }
</style>
</head>
<body>
  <header>
    <div class="office">${escapeHtml(office)}</div>
    <div class="scope">${escapeHtml(data.scope)}</div>
    <h1>${escapeHtml(title)}</h1>
    <div class="meta">Reporting period: ${escapeHtml(dateLabel(data.fromDate))} to ${escapeHtml(dateLabel(data.toDate))}</div>
    <div class="meta">${escapeHtml(basisSummary(data))}</div>
  </header>
  ${sections}
</body>
</html>`;
}
