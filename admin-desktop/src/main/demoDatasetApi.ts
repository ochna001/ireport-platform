import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { DemoDatasetMode, DemoDatasetStage, DemoDatasetStatus } from './demoDatasetSwitch';

export type DatasetSwitchRequest = { expected: DemoDatasetMode; target: DemoDatasetMode };

export function isDatasetSwitchRequest(value: unknown): value is DatasetSwitchRequest {
  const request = value as Partial<DatasetSwitchRequest> | null;
  return Boolean(request && (request.expected === 'demo' || request.expected === 'old') &&
    (request.target === 'demo' || request.target === 'old') && request.target !== request.expected);
}

function verifiedStatus(value: any): DemoDatasetStatus {
  if (!value || !['demo', 'old'].includes(value.active) ||
    !['incidents', 'residents', 'field_officers'].every(key => Number.isInteger(value.counts?.[key]))) {
    throw new Error('The dataset service returned an invalid status.');
  }
  return value;
}

async function datasetApi(client: SupabaseClient, action: 'status' | 'switch' | 'reset_demo' | 'request',
  id?: string, request?: DatasetSwitchRequest) {
  const { data, error } = await client.rpc('ireport_hosted_dataset', {
    p_action: action, p_id: id ?? null, p_expected: action === 'reset_demo' ? 'demo' : request?.expected ?? null,
    p_target: request?.target ?? null,
  }).abortSignal(AbortSignal.timeout(8000));
  if (error) throw new Error(error.message || 'Could not reach the dataset service.');
  return data;
}

export async function runDatasetApi(client: SupabaseClient, request?: DatasetSwitchRequest | 'reset_demo',
  onProgress?: (stage: DemoDatasetStage) => void): Promise<DemoDatasetStatus> {
  if (!request) return verifiedStatus(await datasetApi(client, 'status'));
  const id = randomUUID();
  let result = request === 'reset_demo'
    ? await datasetApi(client, 'reset_demo', id)
    : await datasetApi(client, 'switch', id, request);
  let previousStage: DemoDatasetStage | undefined;
  const until = Date.now() + 150_000;
  while (result?.state === 'queued' || result?.state === 'running') {
    if (result.stage !== previousStage && ['prepare', 'backup', 'load', 'verify'].includes(result.stage)) {
      previousStage = result.stage;
      onProgress?.(result.stage);
    }
    if (Date.now() >= until) break;
    await delay(1600);
    result = await datasetApi(client, 'request', id);
  }
  if (result?.state === 'succeeded') return verifiedStatus(result.result);
  if (result?.state === 'failed') throw new Error(result.error || 'The dataset operation failed.');
  throw new Error('The result could not be verified. Refresh the active dataset before retrying.');
}
