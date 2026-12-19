export interface PdfBytesRequest {
  filename: string;
  bytes: Uint8Array;
}

export interface PdfSaveResult {
  success: boolean;
  canceled?: boolean;
  path?: string;
  opened?: boolean;
  warning?: string;
}

export function pdfExportErrorMessage(error: unknown): string {
  const message = String(error instanceof Error ? error.message : error || '');
  return [
    'The generated PDF could not be read. Generate the report again.',
    'The PDF save dialog could not be opened. Try exporting again.',
    'There is not enough free space to save the PDF. Choose another drive.',
    'The PDF could not be saved to that folder. Choose a writable folder and try again.',
    'The report content is empty. Generate the report again.',
    'The PDF could not be generated. Try exporting the report again.',
  ].find(known => message.includes(known)) || 'The PDF could not be exported. Please try again.';
}
