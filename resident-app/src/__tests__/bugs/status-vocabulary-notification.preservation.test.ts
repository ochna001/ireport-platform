/**
 * Bug 2 — Status vocabulary drift across apps (PRESERVATION tests)
 *
 * Spec: .kiro/specs/incident-lifecycle-consistency
 * Property 2 (Preservation): "Existing canonical statuses and their
 * notification branches"
 *
 * These tests capture behavior that is TRUE TODAY on UNFIXED code and that
 * task 7's fix (adding a `WHEN 'ai_routing'` branch to
 * `notify_reporter_on_status_change()` via `CREATE OR REPLACE FUNCTION`)
 * MUST NOT regress.
 *
 * They are companions to the bug-condition exploration test in
 * `status-vocabulary-notification.exploration.test.ts` (task 5), which
 * demonstrates the OPPOSITE side: there is currently no `WHEN 'ai_routing'`
 * branch, so it falls through to the generic `ELSE` message. That is the bug.
 *
 * This file scopes to the part of Bug 2's Preservation property that is true
 * today in `ireport_v1/supabase/migrations/notify_stations_on_new_incident.sql`:
 *
 *   3.4 The reporter notification trigger's existing status-specific message
 *       branches for `assigned, in_progress, resolved, closed, rejected`
 *       send their exact current messages today. The fix (task 7.5) is
 *       additive-only (adds an `ai_routing` branch via
 *       `CREATE OR REPLACE FUNCTION`), so these 5 branches' exact title/body
 *       text must remain byte-for-byte identical after the fix.
 *
 * SQL trigger functions can't be executed inside a Jest/node unit test
 * without a live Postgres connection, so — mirroring the workspace's existing
 * convention of statically inspecting real production source text (see
 * ireport-admin's station-assignment.preservation.test.ts
 * `extractFunctionBody` helper, and this bug's own exploration test) — this
 * test reads the actual .sql file from disk and inspects the real
 * `CASE NEW.status` block's WHEN branches, so it stays a faithful reflection
 * of the production migration rather than a hand-copied guess.
 *
 * Per task 7.7, these exact tests are re-run unmodified after the fix lands
 * and are expected to keep passing (no regression).
 *
 * Validates: Requirements 3.3, 3.4
 */

import fs from 'fs';
import path from 'path';

const sqlPath = path.join(
  __dirname,
  '../../../supabase/migrations/notify_stations_on_new_incident.sql'
);
const source = fs.readFileSync(sqlPath, 'utf-8');

/**
 * Extracts the `notify_reporter_on_status_change()` function's `CASE
 * NEW.status` block, by locating the function, then the CASE statement, then
 * scanning to its matching `END CASE;`.
 */
function extractStatusChangeCaseBlock(): string {
  const fnIdx = source.indexOf('CREATE OR REPLACE FUNCTION public.notify_reporter_on_status_change');
  expect(fnIdx).toBeGreaterThan(-1);

  const caseIdx = source.indexOf('CASE NEW.status', fnIdx);
  expect(caseIdx).toBeGreaterThan(-1);

  const endCaseIdx = source.indexOf('END CASE;', caseIdx);
  expect(endCaseIdx).toBeGreaterThan(-1);

  return source.slice(caseIdx, endCaseIdx);
}

/**
 * Extracts the `notification_title := '...'` and `notification_body := ...`
 * (first line of the body assignment, since body concatenates NEW.* fields
 * across lines) that immediately follow a given `WHEN '<status>' THEN`
 * branch, up to the next `WHEN`/`ELSE`/`END CASE;`.
 */
function extractBranch(caseBlock: string, status: string): { title: string; bodyFirstLine: string } {
  const whenIdx = caseBlock.indexOf(`WHEN '${status}' THEN`);
  expect(whenIdx).toBeGreaterThan(-1);

  const nextBoundaryRegex = /\n\s*(WHEN\s+'|ELSE)/g;
  nextBoundaryRegex.lastIndex = whenIdx + `WHEN '${status}' THEN`.length;
  const nextMatch = nextBoundaryRegex.exec(caseBlock);
  const branchEndIdx = nextMatch ? nextMatch.index : caseBlock.length;

  const branchText = caseBlock.slice(whenIdx, branchEndIdx);

  const titleMatch = branchText.match(/notification_title\s*:=\s*'([^']+)'/);
  expect(titleMatch).not.toBeNull();

  // notification_body's assignment either starts directly with a quoted
  // literal (e.g. 'assigned') or is prefixed by a single identifier
  // concatenation like `agency_name || '...'` (e.g. 'in_progress') before its
  // first quoted literal — allow an optional leading `<identifier> ||`.
  const bodyMatch = branchText.match(/notification_body\s*:=\s*(?:[\w.]+\s*\|\|\s*)?'([^']+)'/);
  expect(bodyMatch).not.toBeNull();

  return {
    title: titleMatch![1],
    bodyFirstLine: bodyMatch![1],
  };
}

describe('Bug 2 preservation: status vocabulary — notify_stations_on_new_incident.sql (must PASS on unfixed code)', () => {
  const caseBlock = extractStatusChangeCaseBlock();

  it('sanity: the CASE NEW.status block was found and has at least one WHEN branch', () => {
    expect(caseBlock.length).toBeGreaterThan(0);
    expect(caseBlock).toMatch(/WHEN\s+'/);
  });

  it.each([
    ['assigned', '🚔 Report Assigned'],
    ['in_progress', '🚨 Responders On The Way'],
    ['resolved', '✅ Incident Resolved'],
    ['closed', '📋 Case Closed'],
    ['rejected', '❌ Report Rejected'],
  ])(
    "3.4 status '%s' sends its existing status-specific title '%s' today — must remain unchanged after the fix",
    (status, expectedTitle) => {
      const branch = extractBranch(caseBlock, status);
      expect(branch.title).toBe(expectedTitle);
    }
  );

  it("3.4 'assigned' branch's message body opening text is unchanged today", () => {
    const branch = extractBranch(caseBlock, 'assigned');
    expect(branch.bodyFirstLine).toBe('Your ');
  });

  it('3.4 all 5 existing canonical statuses still have their own WHEN branch (not falling to ELSE) today', () => {
    for (const status of ['assigned', 'in_progress', 'resolved', 'closed', 'rejected']) {
      expect(caseBlock).toContain(`WHEN '${status}' THEN`);
    }
  });
});
