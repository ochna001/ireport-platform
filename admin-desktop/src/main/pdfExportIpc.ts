import type { App, BrowserWindow, Dialog, IpcMain, IpcMainInvokeEvent, Shell } from 'electron';
import { savePdfBytes } from './pdfExport';

interface PdfIpcDependencies {
  app: Pick<App, 'getPath'>;
  BrowserWindow: typeof BrowserWindow;
  dialog: Pick<Dialog, 'showSaveDialog'>;
  ipcMain: Pick<IpcMain, 'handle'>;
  shell: Pick<Shell, 'openPath'>;
}

/** Registered once by main; also exercised with real Electron preload/IPC in the smoke harness. */
export function registerPdfExportHandlers(deps: PdfIpcDependencies): void {
  const save = (event: IpcMainInvokeEvent, request: { bytes: unknown; filename: unknown }) => {
    const owner = deps.BrowserWindow.fromWebContents(event.sender);
    return savePdfBytes(request, {
      documentsDirectory: deps.app.getPath('documents'),
      choosePath: options => owner && !owner.isDestroyed()
        ? deps.dialog.showSaveDialog(owner, options) : deps.dialog.showSaveDialog(options),
      openPath: path => deps.shell.openPath(path),
    });
  };
  const saveHtml = async (event: IpcMainInvokeEvent, request: { html: string; filename: string }) => {
    if (typeof request?.html !== 'string' || !request.html.trim()) {
      throw new Error('The report content is empty. Generate the report again.');
    }
    const renderWindow = new deps.BrowserWindow({
      width: 800, height: 600, show: false,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, javascript: false },
    });
    let bytes: Buffer;
    try {
      await renderWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(request.html)}`);
      bytes = await renderWindow.webContents.printToPDF({
        printBackground: true, pageSize: 'A4',
        margins: { top: 0.5, bottom: 0.5, left: 0.5, right: 0.5 },
      });
    } catch {
      throw new Error('The PDF could not be generated. Try exporting the report again.');
    } finally {
      if (!renderWindow.isDestroyed()) renderWindow.destroy();
    }
    return save(event, { bytes, filename: request.filename });
  };
  deps.ipcMain.handle('report:save-pdf-bytes', save);
  // Records HTML and jsPDF output share native Save As and the system PDF viewer.
  deps.ipcMain.handle('report:preview-pdf', saveHtml);
  deps.ipcMain.handle('report:save-pdf', saveHtml);
}
