import type ExcelJS from 'exceljs';
import { join } from 'path';
import type { MdrrmoTallyData } from '../shared/mdrrmoTally';

const municipalities = [
  'Basud', 'Capalonga', 'Daet', 'Jose Panganiban', 'Labo', 'Mercedes',
  'Paracale', 'San Lorenzo Ruiz', 'San Vicente', 'Santa Elena', 'Talisay', 'Vinzons',
];

/** The template's local seals and contact line belong to the Daet station only. */
export function addMdrrmoTallyLetterhead(book: ExcelJS.Workbook, sheet: ExcelJS.Worksheet, data: MdrrmoTallyData): void {
  const scope = String(data.scopeLabel || 'MDRRMO reporting station').trim();
  const matches = municipalities.filter(name => new RegExp(`\\b${name.replace(/ /g, '\\s+')}\\b`, 'i').test(scope));
  const consolidated = /\b(all|consolidated|multiple)\b/i.test(scope);
  const municipality = !consolidated && matches.length === 1 ? matches[0] : null;
  const daet = municipality === 'Daet';
  const line = (first: number, last: number, text: string, size: number, bold = false) => {
    sheet.mergeCells(first, 11, last, 34);
    const cell = sheet.getCell(first, 11);
    cell.value = text;
    cell.font = { name: 'Calibri', size, bold, color: { argb: 'FF000000' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  };
  for (let row = 1; row <= 8; row++) sheet.getRow(row).height = row <= 5 ? 18 : row === 8 ? 19.5 : 15;
  line(1, 1, 'Republic of the Philippines', 15);
  line(2, 2, 'Province of Camarines Norte', 15);
  line(3, 3, municipality ? `Municipality of ${municipality}` : scope, 15);
  line(4, 5, 'MUNICIPAL DISASTER RISK REDUCTION MANAGEMENT OFFICE', 20, true);
  line(6, 7, daet ? 'OPERATION AND WARNING DIVISION' : scope, 20, true);
  line(8, 8, daet ? 'Emergency Hotline: 0912-8555-551 / 0977-802-3496 | Frequency: 138.125 MHz' : '', 15);

  if (daet) {
    const municipalSeal = book.addImage({ filename: join(__dirname, 'data', 'mdrrmo-daet-municipal-logo.jpeg'), extension: 'jpeg' });
    const officeSeal = book.addImage({ filename: join(__dirname, 'data', 'mdrrmo-daet-office-logo.jpeg'), extension: 'jpeg' });
    // Original template extents, with the right seal inset to remain inside AK.
    sheet.addImage(municipalSeal, { tl: { col: 1, row: 1 }, ext: { width: 145, height: 136.4 }, editAs: 'oneCell' });
    sheet.addImage(officeSeal, { tl: { col: 36.05, row: 1 }, ext: { width: 145.47, height: 138.53 }, editAs: 'oneCell' });
  }

  sheet.mergeCells('B9:AK9');
  sheet.getCell('B9').value = `${data.fromDate} to ${data.toDate} | ${scope} | Published final reports only | Report received date (Philippine time)`;
  sheet.getCell('B9').font = { name: 'Calibri', size: 10, color: { argb: 'FF000000' } };
  sheet.getCell('B9').alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
  sheet.getRow(9).height = 20;
}
