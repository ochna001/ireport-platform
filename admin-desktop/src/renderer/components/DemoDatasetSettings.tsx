import { Database, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { DemoDatasetStage, DemoDatasetStatus } from '../../main/demoDatasetSwitch';
import { Modal } from './ui/Modal';

const labels = { demo: 'Demo dataset', old: 'Old records' };
const stages = {
  prepare: { step: 1, label: 'Preparing the switch' },
  backup: { step: 2, label: 'Saving the active dataset' },
  load: { step: 3, label: 'Loading the selected dataset' },
  verify: { step: 4, label: 'Verifying the restored records' },
};

function datasetErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
    : fallback;
}

export default function DemoDatasetSettings() {
  const [status, setStatus] = useState<DemoDatasetStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [operation, setOperation] = useState<'switch' | 'reset' | null>(null);
  const [stage, setStage] = useState<DemoDatasetStage | null>(null);
  const [error, setError] = useState('');

  async function refresh() {
    setLoading(true);
    setError('');
    try {
      const next = await window.api.getDemoDatasetStatus();
      setStatus(next);
      if (!next) setError('Sign out and sign in through Admin Login to switch datasets.');
    } catch (error) {
      setStatus(null);
      setError(datasetErrorMessage(error, 'The dataset could not be read.'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void refresh(); }, []);
  useEffect(() => window.api.onDemoDatasetProgress?.(setStage), []);

  const target = status?.active === 'old' ? 'demo' : 'old';
  const resetting = operation === 'reset';
  const busy = !!operation || loading || !!error;

  async function changeDataset(action: 'switch' | 'reset') {
    if (!status || busy || (action === 'reset' && (!status.canResetDemo || status.active !== 'demo'))) return;
    setOperation(action);
    setError('');
    try {
      const next = action === 'reset'
        ? await window.api.resetDemoDataset()
        : await window.api.switchDemoDataset({ expected: status.active, target });
      if (next) window.location.reload();
    } catch (error) {
      setError(datasetErrorMessage(error, 'The dataset change could not be verified.'));
    } finally {
      setOperation(null);
      setStage(null);
    }
  }

  return (
    <section aria-labelledby="demo-dataset-title" className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex gap-3">
          <Database className="mt-0.5 h-5 w-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
          <div>
            <h2 id="demo-dataset-title" className="font-semibold text-slate-900 dark:text-white">Shared dataset</h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Changes which records Admin, Citizen, and Responder see. The app saves the active dataset before switching.</p>
          </div>
        </div>
        {status && <span className="rounded-full bg-blue-50 px-3 py-1 text-sm font-semibold text-blue-800 dark:bg-blue-950 dark:text-blue-200">{labels[status.active]} active</span>}
      </div>
      {loading && <p role="status" className="mt-3 text-sm text-slate-500 dark:text-slate-400">Checking the active dataset…</p>}
      {error && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{error}</p>}
      {status && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm tabular-nums text-slate-600 dark:text-slate-300">{status.counts.incidents} incidents · {status.counts.residents} residents · {status.counts.field_officers} field officers</p>
          <button type="button" onClick={() => void changeDataset('switch')} disabled={busy}
            className="min-h-10 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 disabled:opacity-50">
            Switch to {labels[target]}
          </button>
        </div>
      )}
      {status?.canResetDemo && status.active === 'demo' && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4 dark:border-slate-700">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Start a fresh demo</h3>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Backs up the demo, then clears its incidents, residents, and field officers.</p>
          </div>
          <button type="button" onClick={() => void changeDataset('reset')} disabled={busy}
            className="min-h-10 rounded-lg border border-red-300 px-4 text-sm font-semibold text-red-800 hover:bg-red-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 disabled:opacity-50 dark:border-red-800 dark:text-red-200 dark:hover:bg-red-950/40">
            Reset Demo
          </button>
        </div>
      )}
      {error && <button type="button" onClick={refresh} disabled={loading}
        className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-medium text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 dark:border-slate-600 dark:text-white">
        <RefreshCw className="h-4 w-4" aria-hidden="true" /> Refresh dataset
      </button>}
      <Modal isOpen={!!operation && !!stage} onClose={() => {}} busy size="sm" title={resetting ? 'Resetting the demo dataset' : 'Switching shared dataset'}>
        {stage && <div className="space-y-3">
          <div role="status" className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="font-medium text-fg-default">{resetting
              ? { prepare: 'Preparing the reset', backup: 'Saving the demo backup', load: 'Clearing demo records', verify: 'Checking the clean dataset' }[stage]
              : stages[stage].label}</span>
            <span className="tabular-nums text-fg-muted">Step {stages[stage].step} of 4</span>
          </div>
          <progress aria-label="Completed dataset stages" max={4} value={stages[stage].step - 1}
            className="block h-2 w-full overflow-hidden rounded-full accent-blue-600" />
          <p className="text-sm text-fg-muted">Keep Admin open to see the result.</p>
        </div>}
      </Modal>
    </section>
  );
}
