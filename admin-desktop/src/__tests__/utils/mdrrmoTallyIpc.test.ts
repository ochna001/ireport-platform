import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { registerMdrrmoTallyHandlers } from '../../main/mdrrmoTallyIpc';
import { loadMdrrmoTallyData } from '../../main/mdrrmoTallyData';
import { createMdrrmoTallyWorkbook } from '../../main/mdrrmoTallyWorkbook';
import { createMdrrmoDetailedStatisticsWorkbook, createMdrrmoDetailedStatisticsCsv } from '../../main/mdrrmoDetailedStatisticsWorkbook';

vi.mock('../../main/mdrrmoTallyData', () => ({ loadMdrrmoTallyData: vi.fn() }));
vi.mock('../../main/mdrrmoTallyWorkbook', () => ({ createMdrrmoTallyWorkbook: vi.fn() }));
vi.mock('../../main/mdrrmoDetailedStatisticsWorkbook', () => ({ createMdrrmoDetailedStatisticsWorkbook: vi.fn(), createMdrrmoDetailedStatisticsCsv: vi.fn() }));
const request = { fromDate: '2026-01-01', toDate: '2026-12-31', stationId: 10 };
let directory: string;
let handlers: Map<string, (...args: any[]) => Promise<any>>;
let showSaveDialog: ReturnType<typeof vi.fn>;
let getClient: ReturnType<typeof vi.fn>;
let openPath: ReturnType<typeof vi.fn>;
const owner = { id: 25, isDestroyed: () => false };
const event = { sender: { id: 100 } };

beforeEach(async () => {
  directory = await fs.mkdtemp(join(tmpdir(), 'ireport-tally-ipc-'));
  handlers = new Map();
  showSaveDialog = vi.fn().mockResolvedValue({ canceled: false, filePath: join(directory, 'tally.csv') });
  openPath = vi.fn().mockResolvedValue('');
  vi.mocked(loadMdrrmoTallyData).mockReset().mockResolvedValue({ ...request, scopeLabel: 'MDRRMO Daet',
    generatedAt: '2026-01-31T00:00:00Z', records: [], excludedNonEmergency: 0 });
  vi.mocked(createMdrrmoTallyWorkbook).mockReset().mockResolvedValue(Buffer.from('test-xlsx-output'));
  vi.mocked(createMdrrmoDetailedStatisticsWorkbook).mockReset().mockResolvedValue(Buffer.from('test-detailed-xlsx-output'));
  vi.mocked(createMdrrmoDetailedStatisticsCsv).mockReset().mockResolvedValue(Buffer.from('test-detailed-csv-output'));
  getClient = vi.fn().mockResolvedValue({ authenticated: true });
  registerMdrrmoTallyHandlers({ app: { getPath: () => directory },
    BrowserWindow: { fromWebContents: () => owner } as any,
    ipcMain: { handle: (channel, handler) => { handlers.set(channel, handler as any); } },
    dialog: { showSaveDialog } as any, shell: { openPath } as any, client: {} as any, getClient,
  });
});
afterEach(async () => { await fs.rm(directory, { recursive: true, force: true }); });
const call = (input: unknown) => handlers.get('reports:export-mdrrmo-tally')!(event, input);

describe('native MDRRMO tally export formats', () => {
  it('resolves the current online identity for preview and stops before data access when it fails', async () => {
    await handlers.get('reports:mdrrmo-tally')!(event, request);
    expect(getClient).toHaveBeenCalledOnce();
    expect(loadMdrrmoTallyData).toHaveBeenCalledWith({ authenticated: true }, request);
    vi.mocked(loadMdrrmoTallyData).mockClear();
    getClient.mockRejectedValueOnce(new Error('Your sign-in session changed.'));
    await expect(call({ ...request, format: 'csv' })).rejects.toThrow('session changed');
    expect(loadMdrrmoTallyData).not.toHaveBeenCalled();
    expect(showSaveDialog).not.toHaveBeenCalled();
  });
  it('saves CSV bytes with a Documents default, CSV filter and a parented native dialog after re-verifying the loader', async () => {
    const result = await call({ ...request, format: 'csv' });
    expect(result).toEqual({ success: true, path: join(directory, 'tally.csv') });
    expect(loadMdrrmoTallyData).toHaveBeenCalledWith({ authenticated: true }, { ...request, format: 'csv' });
    expect(createMdrrmoTallyWorkbook).not.toHaveBeenCalled();
    expect(showSaveDialog).toHaveBeenCalledWith(owner, expect.objectContaining({
      title: 'Save MDRRMO tally CSV',
      defaultPath: join(directory, 'MDRRMO-Tally-2026-01-01-to-2026-12-31.csv'),
      filters: [{ name: 'CSV file', extensions: ['csv'] }],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    }));
    expect([...(await fs.readFile(result.path)).subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(openPath).toHaveBeenCalledWith(result.path);
  });

  it('keeps Excel as the backward-compatible default', async () => {
    await call(request);
    expect(createMdrrmoTallyWorkbook).toHaveBeenCalledTimes(1);
    expect(loadMdrrmoTallyData).toHaveBeenCalledWith({ authenticated: true }, request);
    expect(vi.mocked(loadMdrrmoTallyData).mock.calls[0]).toHaveLength(2);
    expect(createMdrrmoDetailedStatisticsWorkbook).not.toHaveBeenCalled();
    expect(createMdrrmoDetailedStatisticsCsv).not.toHaveBeenCalled();
    expect(showSaveDialog).toHaveBeenCalledWith(owner, expect.objectContaining({
      defaultPath: join(directory, 'MDRRMO-Tally-2026-01-01-to-2026-12-31.xlsx'),
      filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }],
    }));
    expect(await fs.readFile(join(directory, 'tally.csv'), 'utf8')).toBe('test-xlsx-output');
    await call({ ...request, variant: 'tally' });
    const calls = vi.mocked(loadMdrrmoTallyData).mock.calls;
    expect(calls[calls.length - 1]).toHaveLength(2);
    expect(createMdrrmoDetailedStatisticsWorkbook).not.toHaveBeenCalled();
  });

  it('rejects unsupported formats and stale station permission before showing a save dialog or writing a file', async () => {
    await expect(call({ ...request, format: 'html' })).rejects.toThrow('Choose Excel or CSV');
    await expect(call({ ...request, format: null })).rejects.toThrow('Choose Excel or CSV');
    await expect(call({ ...request, variant: 'all' })).rejects.toThrow('Choose Incident tally or Detailed statistics');
    await expect(call({ ...request, variant: null })).rejects.toThrow('Choose Incident tally or Detailed statistics');
    expect(loadMdrrmoTallyData).not.toHaveBeenCalled();
    vi.mocked(loadMdrrmoTallyData).mockRejectedValueOnce(new Error('Your tally is limited to your responsible station.'));
    await expect(call({ ...request, format: 'csv' })).rejects.toThrow('limited to your responsible station');
    expect(showSaveDialog).not.toHaveBeenCalled();
    expect(await fs.readdir(directory)).toEqual([]);
  });

  it.each(['xlsx', 'csv'] as const)('saves a separate detailed %s file using verified detailed data', async format => {
    const input = { ...request, variant: 'details', format };
    const filePath = join(directory, `statistics.${format}`);
    showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath });
    const result = await call(input);
    expect(loadMdrrmoTallyData).toHaveBeenCalledWith({ authenticated: true }, input, true);
    expect(showSaveDialog).toHaveBeenCalledWith(owner, expect.objectContaining({
      title: `Save MDRRMO detailed statistics ${format === 'csv' ? 'CSV' : 'workbook'}`,
      defaultPath: join(directory, `MDRRMO-Detailed-Statistics-2026-01-01-to-2026-12-31.${format}`),
      filters: [{ name: format === 'csv' ? 'CSV file' : 'Excel workbook', extensions: [format] }],
    }));
    expect(result).toEqual({ success: true, path: filePath });
    expect(await fs.readFile(filePath, 'utf8')).toBe(format === 'csv' ? 'test-detailed-csv-output' : 'test-detailed-xlsx-output');
    expect(createMdrrmoTallyWorkbook).not.toHaveBeenCalled();
    expect(format === 'csv' ? createMdrrmoDetailedStatisticsCsv : createMdrrmoDetailedStatisticsWorkbook).toHaveBeenCalledWith(expect.objectContaining({ scopeLabel: 'MDRRMO Daet' }));
    expect(format === 'csv' ? createMdrrmoDetailedStatisticsWorkbook : createMdrrmoDetailedStatisticsCsv).not.toHaveBeenCalled();
  });

  it('checks detailed permissions before generation and preserves an existing file after detailed save cancellation', async () => {
    vi.mocked(loadMdrrmoTallyData).mockRejectedValueOnce(new Error('Your tally is limited to your responsible station.'));
    const input = { ...request, variant: 'details', format: 'csv' };
    await expect(call(input)).rejects.toThrow('limited to your responsible station');
    expect(createMdrrmoDetailedStatisticsCsv).not.toHaveBeenCalled();
    expect(showSaveDialog).not.toHaveBeenCalled();
    const filePath = join(directory, 'protected.csv');
    await fs.writeFile(filePath, 'keep this file');
    showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath });
    expect(await call(input)).toEqual({ success: false, canceled: true });
    expect(await fs.readFile(filePath, 'utf8')).toBe('keep this file');
    expect(openPath).not.toHaveBeenCalled();
  });

  it('rejects multi-year detailed exports before backend access but leaves multi-year tally exports available', async () => {
    const dates = { fromDate: '2025-12-01', toDate: '2026-01-31', stationId: 10 };
    await expect(call({ ...dates, variant: 'details', format: 'csv' })).rejects.toThrow('one annual workbook with four quarters');
    expect(loadMdrrmoTallyData).not.toHaveBeenCalled();
    expect(showSaveDialog).not.toHaveBeenCalled();
    await call({ ...dates, variant: 'tally', format: 'xlsx' });
    expect(loadMdrrmoTallyData).toHaveBeenCalledWith({ authenticated: true }, { ...dates, variant: 'tally', format: 'xlsx' });
    expect(createMdrrmoTallyWorkbook).toHaveBeenCalledTimes(1);
  });

  it('preserves an existing file when saving is canceled and does not launch a viewer', async () => {
    const path = join(directory, 'tally.csv');
    await fs.writeFile(path, 'existing');
    showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: path });
    expect(await call({ ...request, format: 'csv' })).toEqual({ success: false, canceled: true });
    expect(await fs.readFile(path, 'utf8')).toBe('existing');
    expect(openPath).not.toHaveBeenCalled();
  });

  it('reports write failure plainly and retains a successfully saved CSV when its viewer fails', async () => {
    showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: join(directory, 'missing', 'tally.csv') });
    await expect(call({ ...request, format: 'csv' })).rejects.toThrow('Choose a writable folder');
    expect(openPath).not.toHaveBeenCalled();
    openPath.mockResolvedValueOnce('No CSV viewer');
    const result = await call({ ...request, format: 'csv' });
    expect(result).toMatchObject({ success: true, warning: 'The CSV file was saved. Open it from the selected folder.' });
    expect((await fs.readFile(result.path)).length).toBeGreaterThan(3);
  });
});
