import { promises as fs } from 'fs';
import { join } from 'path';
import type { SaveDialogOptions } from 'electron';
import type { PdfSaveResult } from '../shared/pdfExport';

export function pdfFilename(value: unknown): string {
  let name = String(value || 'Report.pdf').split(/[\\/]/).pop() || 'Report.pdf';
  name = name.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').trim() || 'Report.pdf';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = `Report_${name}`;
  return /\.pdf$/i.test(name) ? name : `${name}.pdf`;
}

export function pdfBuffer(value: unknown): Buffer {
  let bytes: Buffer;
  if (value instanceof ArrayBuffer) bytes = Buffer.from(value);
  else if (ArrayBuffer.isView(value)) bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  else throw new Error('The generated PDF could not be read. Generate the report again.');
  if (bytes.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error('The generated PDF could not be read. Generate the report again.');
  }
  return bytes;
}

export interface PdfSaveDependencies {
  documentsDirectory: string;
  choosePath: (options: SaveDialogOptions) => Promise<{ canceled: boolean; filePath?: string }>;
  openPath: (path: string) => Promise<string>;
  writeFile?: (path: string, bytes: Buffer) => Promise<unknown>;
}

/** Native Save As works independently of browser downloads and portable extraction folders. */
export async function savePdfBytes(request: { bytes: unknown; filename: unknown }, deps: PdfSaveDependencies): Promise<PdfSaveResult> {
  const bytes = pdfBuffer(request?.bytes);
  let choice: { canceled: boolean; filePath?: string };
  try {
    choice = await deps.choosePath({
      title: 'Save PDF report', defaultPath: join(deps.documentsDirectory, pdfFilename(request.filename)),
      filters: [{ name: 'PDF report', extensions: ['pdf'] }],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    });
  } catch {
    throw new Error('The PDF save dialog could not be opened. Try exporting again.');
  }
  if (choice.canceled || !choice.filePath) return { success: false, canceled: true };
  try {
    await (deps.writeFile || fs.writeFile)(choice.filePath, bytes);
  } catch (error: any) {
    throw new Error(error?.code === 'ENOSPC'
      ? 'There is not enough free space to save the PDF. Choose another drive.'
      : 'The PDF could not be saved to that folder. Choose a writable folder and try again.');
  }
  try {
    const error = await deps.openPath(choice.filePath);
    if (!error) return { success: true, path: choice.filePath, opened: true };
  } catch { /* The saved PDF remains usable even when no viewer is available. */ }
  return { success: true, path: choice.filePath, opened: false,
    warning: 'The PDF was saved, but Windows could not open it. Open the saved file from its folder.' };
}
