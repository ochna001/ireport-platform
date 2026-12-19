import { describe, expect, it } from 'vitest';
import { normalizeAnalysisError } from '../../renderer/utils/incidentWorkflowError';

describe('AI retry error messages', () => {
  it.each([
    ['An authenticated Admin session or Agent K service key is required', 'Sign out, sign in again'],
    ['Agent K v2 error 401: {"detail":"Invalid or missing API key"}', 'Sign out, sign in again'],
    ['Agent K v2 error 403: internal permission details', 'responsible station account'],
    ['fetch failed', 'Check your connection'],
    ['PIN Admin online access could not be prepared.', 'Admin online access'],
    ['unexpected internal details', 'You can still review the report'],
  ])('explains %s without Electron/server details', (message, expected) => {
    const friendly = normalizeAnalysisError(new Error(`Error invoking remote method 'ai:v2:reanalyzeIncident': Error: ${message}`));
    expect(friendly).toContain(expected);
    expect(friendly).not.toContain('Error invoking');
    expect(friendly).not.toContain('internal');
  });
});
