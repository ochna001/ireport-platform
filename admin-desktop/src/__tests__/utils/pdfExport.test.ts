import { describe, expect, it, vi } from 'vitest';
import { pdfBuffer, pdfFilename, savePdfBytes } from '../../main/pdfExport';
import { pdfExportErrorMessage } from '../../shared/pdfExport';

const pdf = Buffer.from('%PDF-1.4\nSample PDF bytes\n%%EOF');
const dependencies = () => ({
  documentsDirectory: 'C:\\Users\\Example\\Documents',
  choosePath: vi.fn().mockResolvedValue({ canceled: false, filePath: 'C:\\Users\\Example\\Documents\\Report.pdf' }),
  writeFile: vi.fn().mockResolvedValue(undefined),
  openPath: vi.fn().mockResolvedValue(''),
});

describe('native PDF export', () => {
  it('preserves the exact typed-array slice and does not write the surrounding pooled buffer', async () => {
    const wrapped = Buffer.concat([Buffer.from('prefix'), pdf, Buffer.from('suffix')]);
    const view = new Uint8Array(wrapped.buffer, wrapped.byteOffset + 6, pdf.length);
    const deps = dependencies();
    const result = await savePdfBytes({ bytes: view, filename: 'Report.pdf' }, deps);
    expect(deps.writeFile).toHaveBeenCalledWith(expect.any(String), pdf);
    expect(result).toEqual({ success: true, opened: true, path: 'C:\\Users\\Example\\Documents\\Report.pdf' });
    expect(deps.choosePath.mock.calls[0][0].defaultPath).toContain('Documents');
  });
  it('treats a canceled save dialog as a normal cancellation without writing or opening anything', async () => {
    const deps = dependencies();
    deps.choosePath.mockResolvedValue({ canceled: true });
    expect(await savePdfBytes({ bytes: pdf, filename: 'Report.pdf' }, deps)).toEqual({ success: false, canceled: true });
    expect(deps.writeFile).not.toHaveBeenCalled();
    expect(deps.openPath).not.toHaveBeenCalled();
  });
  it('reports a permission failure without leaking a personal path or pretending that the PDF was saved', async () => {
    const deps = dependencies();
    deps.writeFile.mockRejectedValue(Object.assign(new Error('EACCES C:\\private\\patient.pdf'), { code: 'EACCES' }));
    await expect(savePdfBytes({ bytes: pdf, filename: 'Report.pdf' }, deps)).rejects.toThrow('Choose a writable folder');
    expect(deps.openPath).not.toHaveBeenCalled();
  });
  it('keeps a successful save successful when Windows has no PDF viewer', async () => {
    const deps = dependencies();
    deps.openPath.mockResolvedValue('No application is associated with this file');
    const result = await savePdfBytes({ bytes: pdf, filename: 'Report.pdf' }, deps);
    expect(result.success).toBe(true);
    expect(result.opened).toBe(false);
    expect(result.warning).toContain('PDF was saved');
  });
  it('rejects empty or non-PDF payloads before opening a dialog', async () => {
    const deps = dependencies();
    await expect(savePdfBytes({ bytes: new Uint8Array(), filename: 'Report.pdf' }, deps)).rejects.toThrow('generated PDF could not be read');
    expect(deps.choosePath).not.toHaveBeenCalled();
    expect(() => pdfBuffer('data:application/pdf;base64,invalid')).toThrow();
  });
  it('uses a safe PDF filename rather than writing relative to the portable app', () => {
    expect(pdfFilename('C:\\Temp\\Report:INC/2026.pdf')).toBe('2026.pdf');
    expect(pdfFilename('NUL.pdf')).toBe('Report_NUL.pdf');
    expect(pdfFilename('Report')).toBe('Report.pdf');
  });
  it('shows the known native error through Electron wrappers and hides unrelated implementation errors', () => {
    expect(pdfExportErrorMessage(new Error("Error invoking remote method 'report:save-pdf-bytes': Error: The PDF could not be saved to that folder. Choose a writable folder and try again."))).toContain('Choose a writable folder');
    expect(pdfExportErrorMessage(new Error('Internal JSON operation failed for user 123'))).toBe('The PDF could not be exported. Please try again.');
  });
});
