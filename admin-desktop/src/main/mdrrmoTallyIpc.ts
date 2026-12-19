import type { App, BrowserWindow, Dialog, IpcMain, Shell } from 'electron';
import { promises as fs } from 'fs';
import { join } from 'path';
import { loadMdrrmoTallyData } from './mdrrmoTallyData';
import { createMdrrmoTallyWorkbook } from './mdrrmoTallyWorkbook';
import { createMdrrmoTallyCsv } from './mdrrmoTallyCsv';
import { createMdrrmoDetailedStatisticsWorkbook, createMdrrmoDetailedStatisticsCsv } from './mdrrmoDetailedStatisticsWorkbook';
import { validateTallyRequest, type MdrrmoTallyRequest, type MdrrmoTallyExportRequest, type MdrrmoTallySaveResult } from '../shared/mdrrmoTally';

export function registerMdrrmoTallyHandlers(deps: {
  app: Pick<App, 'getPath'>; BrowserWindow: typeof BrowserWindow;
  dialog: Pick<Dialog, 'showSaveDialog'>; ipcMain: Pick<IpcMain, 'handle'>;
  shell: Pick<Shell, 'openPath'>; client: Parameters<typeof loadMdrrmoTallyData>[0];
  getClient?: () => Promise<Parameters<typeof loadMdrrmoTallyData>[0]>;
}) {
  deps.ipcMain.handle('reports:mdrrmo-tally', async (_event, request: MdrrmoTallyRequest) => loadMdrrmoTallyData(deps.getClient ? await deps.getClient() : deps.client, request));
  deps.ipcMain.handle('reports:export-mdrrmo-tally', async (event, request: MdrrmoTallyExportRequest): Promise<MdrrmoTallySaveResult> => {
    const format = request?.format === undefined ? 'xlsx' : request.format;
    if (format !== 'xlsx' && format !== 'csv') throw new Error('Choose Excel or CSV for the tally export.');
    const variant = request?.variant === undefined ? 'tally' : request.variant;
    if (variant !== 'tally' && variant !== 'details') throw new Error('Choose Incident tally or Detailed statistics for the export.');
    const detailed = variant === 'details';
    if (detailed) {
      const dates = validateTallyRequest(request);
      if (dates.fromDate.slice(0, 4) !== dates.toDate.slice(0, 4)) {
        throw new Error('Detailed statistics uses one annual workbook with four quarters. Choose dates within a single year.');
      }
    }
    // Re-read the published records and authenticated scope; never trust renderer counts or file bytes.
    const client = deps.getClient ? await deps.getClient() : deps.client;
    const data = detailed ? await loadMdrrmoTallyData(client, request, true) : await loadMdrrmoTallyData(client, request);
    const bytes = detailed
      ? (format === 'csv' ? await createMdrrmoDetailedStatisticsCsv(data) : await createMdrrmoDetailedStatisticsWorkbook(data))
      : (format === 'csv' ? createMdrrmoTallyCsv(data) : await createMdrrmoTallyWorkbook(data));
    const owner = deps.BrowserWindow.fromWebContents(event.sender);
    const fileLabel = format === 'csv' ? 'CSV file' : 'Excel workbook';
    const options = { title: detailed ? `Save MDRRMO detailed statistics ${format === 'csv' ? 'CSV' : 'workbook'}` : `Save MDRRMO tally ${format === 'csv' ? 'CSV' : 'sheet'}`,
      defaultPath: join(deps.app.getPath('documents'), `MDRRMO-${detailed ? 'Detailed-Statistics' : 'Tally'}-${data.fromDate}-to-${data.toDate}.${format}`),
      filters: [{ name: fileLabel, extensions: [format] }],
      properties: ['showOverwriteConfirmation', 'createDirectory'] as ('showOverwriteConfirmation' | 'createDirectory')[],
    };
    const result = owner && !owner.isDestroyed() ? await deps.dialog.showSaveDialog(owner, options) : await deps.dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return { success: false, canceled: true };
    try { await fs.writeFile(result.filePath, bytes); }
    catch { throw new Error(`The ${detailed ? 'detailed statistics' : 'tally'} could not be saved. Choose a writable folder with enough free space.`); }
    let warning: string | undefined;
    try {
      if (await deps.shell.openPath(result.filePath)) warning = `The ${format === 'csv' ? 'CSV' : 'Excel'} file was saved. Open it from the selected folder.`;
    } catch { warning = `The ${format === 'csv' ? 'CSV' : 'Excel'} file was saved. Open it from the selected folder.`; }
    return { success: true, path: result.filePath, ...(warning ? { warning } : {}) };
  });
}
