import ExcelJS from 'exceljs';
import { buildTallyDisplayPeriods, buildTallyPeriods, MDRRMO_TALLY_CATEGORIES, tallyReceivedDate, validateTallyRequest,
  type MdrrmoTallyData, type TallyPeriod, type TallyDisplayPeriod } from '../shared/mdrrmoTally';
import { addMdrrmoTallyLetterhead } from './mdrrmoTallyLetterhead';

/** Application export: a self-contained XLSX, with the supplied MDRRMO table layout. */
export async function createMdrrmoTallyWorkbook(input: MdrrmoTallyData): Promise<Buffer> {
  validateTallyRequest(input);
  const records = [...new Map(input.records.map(record => [record.id, record])).values()]
    .filter(record => { const date = tallyReceivedDate(record.reportedAt); return date >= input.fromDate && date <= input.toDate; });
  const data = { ...input, records };
  const monthly = buildTallyDisplayPeriods(data, 'month');
  const quarterly = buildTallyDisplayPeriods(data, 'quarter');
  const book = new ExcelJS.Workbook();
  book.creator = 'iReport';
  book.created = new Date(data.generatedAt);
  book.calcProperties.fullCalcOnLoad = true;
  const tally = book.addWorksheet('TALLY', { views: [{ state: 'frozen', xSplit: 2, ySplit: 11, showGridLines: false }] });
  const years = [...new Set(monthly.map(period => period.key.slice(0, 4)))];
  const quarterSheets = years.flatMap(year => [1, 2, 3, 4].map(quarter => ({ year, quarter,
    sheet: book.addWorksheet(years.length === 1 ? `${quarter}Q` : `${quarter}Q ${year}`, {
      views: [{ state: 'frozen', xSplit: 2, ySplit: 11, showGridLines: false }],
    }),
  })));
  const source = book.addWorksheet('Incident register', { views: [{ state: 'frozen', ySplit: 5, showGridLines: false }] });
  const label = (value: unknown) => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, 32000);
  const mergedText = (sheet: ExcelJS.Worksheet, row: number, start: number, end: number, value: string) => {
    sheet.mergeCells(row, start, row, end);
    const cell = sheet.getCell(row, start);
    cell.value = label(value);
    cell.font = { name: 'Calibri', size: 11 };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  };
  const unknown = records.filter(record => !record.category).length;
  const missingPatients = records.filter(record => record.patients === null).length;
  for (const sheet of [tally, ...quarterSheets.map(item => item.sheet)]) {
    sheet.getColumn(1).width = 3;
    sheet.getColumn(2).width = 14;
    MDRRMO_TALLY_CATEGORIES.forEach((_, index) => [9.14, 5.14, 8.14, 5.14].forEach((width, offset) => {
      sheet.getColumn(3 + index * 4 + offset).width = width;
    }));
    sheet.getColumn(35).width = 3;
    sheet.getColumn(36).width = 27.14;
    sheet.getColumn(37).width = 26.14;
    addMdrrmoTallyLetterhead(book, sheet, data);
  }
  mergedText(source, 1, 1, 7, 'Published reports included in the MDRRMO tally');
  source.getCell('A1').font = { name: 'Calibri', size: 14, bold: true };
  mergedText(source, 2, 1, 7, `${data.scopeLabel} | ${data.fromDate} to ${data.toDate} | Report received date (Philippine time)`);
  mergedText(source, 3, 1, 7, 'One row per published incident. Patient names, contact details and clinical notes are not included.');
  const headers = ['Incident reference', 'Report received date (PHT)', 'Published at (PHT)', 'Responsible station', 'Tally category', 'Patients recorded', 'Data notes'];
  headers.forEach((header, index) => {
    const cell = source.getCell(5, index + 1); cell.value = header;
    cell.font = { name: 'Calibri', size: 11, bold: true };
    cell.alignment = { wrapText: true, vertical: 'middle' };
  });
  [24, 24, 25, 28, 27, 20, 65].forEach((width, index) => source.getColumn(index + 1).width = width);
  source.getRow(5).height = 32;
  records.forEach((record, index) => {
    const row = source.getRow(index + 6);
    const received = tallyReceivedDate(record.reportedAt);
    const publication = new Date(record.publishedAt);
    row.values = [label(record.reference), new Date(`${received}T00:00:00Z`),
      Number.isFinite(publication.getTime()) ? new Date(publication.getTime() + 8 * 60 * 60 * 1000) : null,
      label(record.stationName), MDRRMO_TALLY_CATEGORIES.find(category => category.key === record.category)?.label || 'Needs classification',
      record.patients ?? 'Not recorded', record.issues.length ? label(record.issues.join('; ')) : null];
    row.font = { name: 'Calibri', size: 11 };
    row.alignment = { vertical: 'top', wrapText: true };
    row.getCell(2).numFmt = 'yyyy-mm-dd'; row.getCell(3).numFmt = 'yyyy-mm-dd hh:mm';
    row.getCell(2).alignment = { horizontal: 'left', vertical: 'top' }; row.getCell(3).alignment = { horizontal: 'left', vertical: 'top' };
    row.getCell(6).numFmt = '#,##0';
    row.height = record.issues.length ? 34 : 20;
  });
  source.autoFilter = { from: 'A5', to: `G${Math.max(6, records.length + 5)}` };
  const endSource = Math.max(6, records.length + 5);
  const dateRange = `'Incident register'!$B$6:$B$${endSource}`;
  const categoryRange = `'Incident register'!$E$6:$E$${endSource}`;
  const patientRange = `'Incident register'!$F$6:$F$${endSource}`;
  const categoriesText = (column: number, row: number) => `${tally.getColumn(column).letter}$${row}`;
  const periodFilter = (period: TallyPeriod) => {
    const year = Number(period.key.slice(0, 4));
    const month = period.key.includes('Q') ? (Number(period.key.slice(-1)) - 1) * 3 + 1 : Number(period.key.slice(5));
    const span = period.key.includes('Q') ? 3 : 1;
    return `${dateRange},">="&DATE(${year},${month},1),${dateRange},"<"&DATE(${year},${month + span},1)`;
  };
  const partialValue = (known: number, count: number, incidents: number): number | string => count
    ? count === incidents ? 'Not recorded' : `${known} known` : known;
  const patientFormula = (matching: string, known: string) => {
    const missing = `COUNTIFS(${matching},${patientRange},"Not recorded")`;
    return `IF(${missing}>0,IF(${missing}=COUNTIFS(${matching}),"Not recorded",${known}&" known"),${known})`;
  };
  const periodSpan = (periods: TallyPeriod[]) => {
    const parts = (period: TallyPeriod) => ({ year: Number(period.key.slice(0, 4)),
      month: period.key.includes('Q') ? (Number(period.key.slice(-1)) - 1) * 3 + 1 : Number(period.key.slice(5)),
      span: period.key.includes('Q') ? 3 : 1 });
    const first = parts(periods[0]), last = parts(periods[periods.length - 1]);
    return `${dateRange},">="&DATE(${first.year},${first.month},1),${dateRange},"<"&DATE(${last.year},${last.month + last.span},1)`;
  };
  const outline: Partial<ExcelJS.Borders> = { top: { style: 'thin' }, bottom: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' } };
  const block = (tally: ExcelJS.Worksheet, headerRow: number, periods: TallyDisplayPeriod[], quarterlyBlock: boolean) => {
    const first = headerRow + 2, last = first + periods.length - 1, total = last + 1;
    const selectedCount = periods.filter(period => period.included).length;
    const scopeFilters = periodSpan(periods);
    tally.mergeCells(headerRow, 2, headerRow + 1, 2);
    tally.getCell(headerRow, 2).value = quarterlyBlock ? 'QUARTERLY' : 'MONTH';
    MDRRMO_TALLY_CATEGORIES.forEach((category, index) => {
      const column = 3 + index * 4;
      tally.mergeCells(headerRow, column, headerRow, column + 3);
      tally.getCell(headerRow, column).value = category.label;
      ['INCIDENTS', 'RANK', 'PATIENTS', 'RANK'].forEach((text, offset) => tally.getCell(headerRow + 1, column + offset).value = text);
    });
    if (quarterlyBlock) {
      tally.mergeCells(headerRow, 36, headerRow, 37); tally.getCell(headerRow, 36).value = 'TOTAL PER QUARTER';
      tally.getCell(headerRow + 1, 36).value = 'INCIDENT'; tally.getCell(headerRow + 1, 37).value = 'PATIENTS';
    } else {
      tally.mergeCells(headerRow, 36, headerRow + 1, 36); tally.getCell(headerRow, 36).value = 'TOTAL INCIDENTS BY MONTH';
      tally.mergeCells(headerRow, 37, headerRow + 1, 37); tally.getCell(headerRow, 37).value = 'TOTAL PATIENTS BY MONTH';
    }
    periods.forEach((period, index) => {
      const row = first + index;
      const quarterNames = ['1st Quarter', '2nd Quarter', '3rd Quarter', '4th Quarter'];
      tally.getCell(row, 2).value = quarterlyBlock
        ? `${quarterNames[Number(period.key.slice(-1)) - 1]}${years.length > 1 ? ` ${period.key.slice(0, 4)}` : ''}`
        : new Date(`${period.key}-01T00:00:00Z`).toLocaleString('en-PH', {
          month: 'long', ...(years.length > 1 ? { year: 'numeric' as const } : {}), timeZone: 'UTC',
        }).toUpperCase();
      if (!period.included) return;
      const filters = periodFilter(period);
      MDRRMO_TALLY_CATEGORIES.forEach((category, categoryIndex) => {
        const column = 3 + categoryIndex * 4;
        const cell = period.categories[category.key];
        const countColumn = tally.getColumn(column).letter;
        const patientsColumn = tally.getColumn(column + 2).letter;
        const matching = `${filters},${categoryRange},${categoriesText(column, headerRow)}`;
        tally.getCell(row, column).value = { formula: `COUNTIFS(${matching})`, result: cell.incidents };
        const known = `SUMIFS(${patientRange},${matching})`;
        tally.getCell(row, column + 2).value = { formula: patientFormula(matching, known), result: partialValue(cell.patients, cell.unknownPatients, cell.incidents) };
        tally.getCell(row, column + 1).value = { formula: `RANK(${countColumn}${row},${countColumn}$${first}:${countColumn}$${last},0)+COUNTIFS(${countColumn}$${first}:${countColumn}${row},${countColumn}${row},${countColumn}$${first}:${countColumn}${row},"<>")-1`, result: cell.incidentRank };
        tally.getCell(row, column + 3).value = { formula: `IF(COUNT(${patientsColumn}$${first}:${patientsColumn}$${last})=${selectedCount},RANK(${patientsColumn}${row},${patientsColumn}$${first}:${patientsColumn}$${last},0)+COUNTIFS(${patientsColumn}$${first}:${patientsColumn}${row},${patientsColumn}${row},${patientsColumn}$${first}:${patientsColumn}${row},"<>")-1,"")`, result: cell.patientRank ?? '' };
      });
      const cells = MDRRMO_TALLY_CATEGORIES.map((_, index) => `${tally.getColumn(3 + index * 4).letter}${row}`);
      const values = Object.values(period.categories);
      tally.getCell(row, 36).value = { formula: `SUM(${cells.join(',')})`, result: values.reduce((sum, cell) => sum + cell.incidents, 0) };
      const valid = `${filters},${categoryRange},"<>Needs classification"`;
      const known = `SUMIFS(${patientRange},${valid})`;
      tally.getCell(row, 37).value = { formula: patientFormula(valid, known), result: partialValue(values.reduce((sum, cell) => sum + cell.patients, 0), values.reduce((sum, cell) => sum + cell.unknownPatients, 0), values.reduce((sum, cell) => sum + cell.incidents, 0)) };
    });
    tally.getCell(total, 2).value = 'TOTAL';
    MDRRMO_TALLY_CATEGORIES.forEach((category, index) => {
      if (!selectedCount) return;
      const column = 3 + index * 4; const letter = tally.getColumn(column).letter;
      const values = periods.map(period => period.categories[category.key]);
      tally.getCell(total, column).value = { formula: `SUM(${letter}${first}:${letter}${last})`, result: values.reduce((sum, cell) => sum + cell.incidents, 0) };
      const matching = `${scopeFilters},${categoryRange},${categoriesText(column, headerRow)}`; const known = `SUMIFS(${patientRange},${matching})`;
      tally.getCell(total, column + 2).value = { formula: patientFormula(matching, known), result: partialValue(values.reduce((sum, cell) => sum + cell.patients, 0), values.reduce((sum, cell) => sum + cell.unknownPatients, 0), values.reduce((sum, cell) => sum + cell.incidents, 0)) };
    });
    const allCells = periods.flatMap(period => Object.values(period.categories));
    if (selectedCount) {
      tally.getCell(total, 36).value = { formula: `SUM(AJ${first}:AJ${last})`, result: allCells.reduce((sum, cell) => sum + cell.incidents, 0) };
      const matching = `${scopeFilters},${categoryRange},"<>Needs classification"`; const known = `SUMIFS(${patientRange},${matching})`;
      tally.getCell(total, 37).value = { formula: patientFormula(matching, known), result: partialValue(allCells.reduce((sum, cell) => sum + cell.patients, 0), allCells.reduce((sum, cell) => sum + cell.unknownPatients, 0), allCells.reduce((sum, cell) => sum + cell.incidents, 0)) };
    }
    for (let row = headerRow; row <= total; row++) {
      tally.getRow(row).height = row <= headerRow + 1 ? 22 : 21;
      for (let column = 2; column <= 37; column++) {
        if (column === 35) continue;
        const cell = tally.getCell(row, column); cell.border = outline;
        cell.font = { name: 'Calibri', size: row < first ? 10 : 11, bold: row < first || row === total || column === 2 };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.numFmt = '#,##0';
      }
    }
    return total;
  };
  const monthlyEnd = block(tally, 10, monthly, false);
  const quarterlyEnd = block(tally, monthlyEnd + 3, quarterly, true);
  for (const { year, quarter, sheet } of quarterSheets) {
    let rows = monthly.filter(period => period.key.startsWith(year) && Math.ceil(Number(period.key.slice(5)) / 3) === quarter);
    const quarterStart = `${year}-${String((quarter - 1) * 3 + 1).padStart(2, '0')}-01`;
    const quarterEnd = new Date(Date.UTC(Number(year), quarter * 3, 0)).toISOString().slice(0, 10);
    const fromDate = data.fromDate > quarterStart ? data.fromDate : quarterStart;
    const toDate = data.toDate < quarterEnd ? data.toDate : quarterEnd;
    if (fromDate <= toDate) {
      const local = new Map(buildTallyPeriods({ ...data, fromDate, toDate }, 'month').map(period => [period.key, period]));
      rows = rows.map(period => ({ ...(local.get(period.key) || period), included: period.included }));
    }
    block(sheet, 10, rows, false);
    mergedText(sheet, 17, 2, 37, `Quarter ${quarter}, ${year}. Blank periods are outside the selected dates. Zero means no published emergency incidents in scope.`);
    mergedText(sheet, 18, 2, 37, 'Data gaps and report references are listed in Incident register.');
  }
  const notes = [
    'Date basis: report received date in Philippine time. Selected dates may cover partial months or quarters.',
    'Blank calendar rows are outside the selected dates. Zero means no published emergency incidents in scope.',
    'Rank compares each incident type across the displayed periods, highest count first. Earlier periods win ties. It is not an urgency rating.',
    '“known” marks a partial patient total. Patient ranks are blank where missing data prevents a complete comparison.',
    `Unclassified published reports: ${unknown}. These are listed in Incident register and excluded from the eight type totals.`,
    `Explicit non-emergency or standby reports excluded: ${data.excludedNonEmergency}. Routine services are outside this immediate-emergency tally.`,
    `Disaster assessments without an emergency tally category excluded: ${data.excludedDisaster ?? 0}.`,
    'Table layout: Tally_Ireport_Mdrrmo.xlsx. Shifted merges and month labels have been corrected in this export.',
    `Generated: ${new Date(data.generatedAt).toLocaleString('en-PH', { timeZone: 'Asia/Manila' })} PHT. This export does not change published reports.`,
  ];
  notes.forEach((text, index) => mergedText(tally, quarterlyEnd + 2 + index, 2, 37, text));
  if (unknown || missingPatients) {
    const warning = [unknown ? `${unknown} published report(s) need a tally category and are excluded from type totals.` : '',
      missingPatients ? `${missingPatients} report(s) have no patient total. Partial counts are marked “known”.` : ''].filter(Boolean).join(' ');
    mergedText(tally, quarterlyEnd + 1, 2, 37, warning);
    tally.getCell(quarterlyEnd + 1, 2).font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF9C4600' } };
  }
  // OOXML paper size 8 is A3 (the library's narrow enum omits this valid size).
  tally.pageSetup = { orientation: 'landscape', paperSize: 8 as ExcelJS.PaperSize, fitToPage: true, fitToWidth: 2, fitToHeight: 0,
    printArea: `B1:AK${quarterlyEnd + notes.length + 1}`, printTitlesRow: '10:11', printTitlesColumn: 'B:B', margins: { left: 0.25, right: 0.25, top: 0.4, bottom: 0.4, header: 0.15, footer: 0.15 } };
  for (const { sheet } of quarterSheets) sheet.pageSetup = { ...tally.pageSetup, printArea: 'B1:AK18' };
  source.pageSetup = { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '5:5' };
  return Buffer.from(await book.xlsx.writeBuffer());
}
