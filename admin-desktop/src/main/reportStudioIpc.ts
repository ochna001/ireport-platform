import type { App, BrowserWindow, Dialog, IpcMain } from 'electron';
import { promises as fs } from 'fs';
import { join } from 'path';
import { loadReportStudio } from './reportStudioData';
import { studioWorkbook, studioCsv, studioHtml } from './reportStudioExport';
import { validateStudioRequest, type StudioRequest, type StudioExportOptions } from '../shared/reportStudio';
import { reportTitle } from '../shared/reportLabels';

export function registerReportStudio(deps: {
  app: Pick<App, 'getPath'>;
  BrowserWindow: typeof BrowserWindow;
  dialog: Pick<Dialog, 'showSaveDialog'>;
  ipcMain: Pick<IpcMain, 'handle'>;
  client: Parameters<typeof loadReportStudio>[0];
  getClient?: () => Promise<Parameters<typeof loadReportStudio>[0]>;
}) {
  deps.ipcMain.handle('reports:studio-preview', async (_e, request: StudioRequest) =>
    loadReportStudio(deps.getClient ? await deps.getClient() : deps.client, request)
  );
  deps.ipcMain.handle('reports:studio-export', async (event, input: StudioRequest & StudioExportOptions & { format: 'xlsx' | 'csv' | 'pdf' }) => {
    const request = validateStudioRequest(input);
    if (!['xlsx', 'csv', 'pdf'].includes(input.format)) throw new Error('Choose Excel, PDF, or CSV.');
    const data = await loadReportStudio(deps.getClient ? await deps.getClient() : deps.client, request);
    if (!data.records.length && request.template.layout === 'register' && request.template.contentMode !== 'grand_total') {
      throw new Error('No reports match this scope.');
    }
    let bytes: Buffer;
    if (input.format === 'xlsx') {
      bytes = await studioWorkbook(data, request.template, input);
    } else if (input.format === 'csv') {
      bytes = studioCsv(data, request.template, input.sheets || input.sheet);
    } else {
      const html = studioHtml(data, request.template, input);
      const renderWindow = new deps.BrowserWindow({
        width: 1024,
        height: 768,
        show: false,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, javascript: false },
      });
      try {
        await renderWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        bytes = await renderWindow.webContents.printToPDF({
          printBackground: true,
          pageSize: 'A4',
          landscape: true,
          margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 },
        });
      } catch {
        throw new Error('The PDF could not be generated. Try exporting the report again.');
      } finally {
        if (!renderWindow.isDestroyed()) renderWindow.destroy();
      }
    }
    const owner = deps.BrowserWindow.fromWebContents(event.sender);
    const filterLabel = input.format === 'xlsx' ? 'Excel workbook' : input.format === 'pdf' ? 'PDF document' : 'CSV table';
    const options = {
      title: 'Save report',
      defaultPath: join(
        deps.app.getPath('documents'),
        `${reportTitle(request.template).replace(/[^a-zA-Z0-9 -]/g, '').trim() || 'Report'}-${request.fromDate}-to-${request.toDate}.${input.format}`
      ),
      filters: [{ name: filterLabel, extensions: [input.format] }],
    };
    const result = owner ? await deps.dialog.showSaveDialog(owner, options) : await deps.dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return { canceled: true };
    try {
      await fs.writeFile(result.filePath, bytes);
    } catch {
      throw new Error('Could not save the report. Choose a writable folder.');
    }
    return { path: result.filePath };
  });
}
