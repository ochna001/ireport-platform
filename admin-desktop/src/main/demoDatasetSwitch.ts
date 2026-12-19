import { execFile } from 'child_process';
import { app } from 'electron';
import { existsSync, readFileSync } from 'fs';
import { isAbsolute, join } from 'path';
import { createInterface } from 'readline';
import { promisify } from 'util';

export type DemoDatasetMode = 'demo' | 'old';
export type DemoDatasetStage = 'prepare' | 'backup' | 'load' | 'verify';
export interface DemoDatasetStatus {
  active: DemoDatasetMode;
  canResetDemo?: boolean;
  counts: { incidents: number; residents: number; field_officers: number };
}

const projectUrl = (process.env.DEMO_SUPABASE_URL || 'https://your-demo-project.supabase.co').replace(/\/+$/, '');
const run = promisify(execFile);

export function getDemoDatasetConfig(url: string) {
  if (url.replace(/\/+$/, '') !== projectUrl || !process.env.LOCALAPPDATA) return null;
  const file = join(process.env.LOCALAPPDATA, 'iReport', 'Demo', 'dataset-switch.private.json');
  if (!existsSync(file)) return null;
  const config = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (typeof config.python !== 'string' || !isAbsolute(config.python) ||
      typeof config.backupFolder !== 'string' || !isAbsolute(config.backupFolder) ||
      typeof config.initialHash !== 'string' || !/^[a-f0-9]{64}$/.test(config.initialHash)) {
    throw new Error('The dataset switch configuration is invalid.');
  }
  return { python: config.python as string, backupFolder: config.backupFolder as string, initialHash: config.initialHash as string };
}

export async function runDemoDatasetSwitch(
  config: NonNullable<ReturnType<typeof getDemoDatasetConfig>>,
  request?: { expected: DemoDatasetMode; target: DemoDatasetMode },
  onProgress?: (stage: DemoDatasetStage) => void,
): Promise<DemoDatasetStatus> {
  const script = app.isPackaged
    ? join(process.resourcesPath, 'demo-dataset-switch.py')
    : join(app.getAppPath(), 'scripts', 'demo-dataset-switch.py');
  const args = [script, request ? 'switch' : 'status', '--backup-folder', config.backupFolder, '--initial-hash', config.initialHash];
  if (request) args.push('--expected', request.expected, '--target', request.target);
  try {
    const running = run(config.python, args, { windowsHide: true, timeout: 120_000, maxBuffer: 64 * 1024 });
    if (onProgress && running.child.stderr) {
      createInterface({ input: running.child.stderr }).on('line', (line) => {
        const stage = /^iReport-progress: (backup|load|verify)$/.exec(line)?.[1];
        if (stage) onProgress(stage as DemoDatasetStage);
      });
    }
    const { stdout } = await running;
    const status = JSON.parse(stdout);
    if (!['demo', 'old'].includes(status.active) || !status.counts) throw new Error('Invalid status');
    return status;
  } catch (error) {
    const message = (error as { stderr?: string }).stderr?.split(/\r?\n/).find(line => line.startsWith('iReport: '));
    if (message) throw new Error(message.slice(9));
    throw new Error(request
      ? 'Could not verify the switch. Refresh the active dataset before trying again.'
      : 'Could not read the shared dataset. Check this PC’s database connection and backup folder.');
  }
}
