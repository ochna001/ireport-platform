/**
 * Bug 2 — Status vocabulary drift across apps (bug condition exploration test)
 *
 * Spec: .kiro/specs/incident-lifecycle-consistency
 * Property 1 (Bug Condition): "Canonical status not recognized by a given source"
 *
 * Bug condition (from design.md):
 *   isBugCondition(input) == input.statusValue NOT IN input.source.recognizedStatusSet
 *                            AND input.statusValue IN CANONICAL_STATUS_SET
 *
 * Canonical status list (7 values, per design.md Glossary):
 *   pending, assigned, in_progress, resolved, closed, rejected, ai_routing
 *
 * This file targets the fourth drifted source named in task 5:
 *   ireport_v1/supabase/migrations/notify_stations_on_new_incident.sql
 *   notify_reporter_on_status_change()'s `CASE NEW.status` block, which has
 *   no `WHEN 'ai_routing'` branch and falls through to the generic `ELSE`
 *   message instead of a status-specific one.
 *
 * SQL trigger functions can't be executed inside a Jest/node unit test
 * without a live Postgres connection, so — mirroring the workspace's existing
 * convention of statically inspecting real production source text (see
 * ireport-admin's station-assignment.preservation.test.ts
 * `extractFunctionBody` helper) — this test reads the actual .sql file from
 * disk and inspects the real `CASE NEW.status` block's WHEN branches, so it
 * stays a faithful reflection of the production migration rather than a
 * hand-copied guess that could itself drift.
 *
 * CRITICAL: This test MUST FAIL (or demonstrate the defect) on unfixed code.
 * DO NOT attempt to fix notify_stations_on_new_incident.sql when this fails.
 *
 * Validates: Requirements 1.4, 1.5, 1.6, 1.7
 */

import fs from 'fs';
import path from 'path';

const CANONICAL_STATUS_SET = [
  'pending',
  'assigned',
  'in_progress',
  'resolved',
  'closed',
  'rejected',
  'ai_routing',
];

const sqlPath = path.join(
  __dirname,
  '../../../supabase/migrations/notify_stations_on_new_incident.sql'
);
const source = fs.readFileSync(sqlPath, 'utf-8');

/**
 * Extracts the list of `WHEN '<status>'` branch values inside the
 * `notify_reporter_on_status_change()` function's `CASE NEW.status` block,
 * by locating the function, then the CASE statement, then scanning to its
 * matching `END CASE;`.
 */
function extractStatusChangeCaseBranches(): string[] {
  const fnIdx = source.indexOf('CREATE OR REPLACE FUNCTION public.notify_reporter_on_status_change');
  expect(fnIdx).toBeGreaterThan(-1);

  const caseIdx = source.indexOf('CASE NEW.status', fnIdx);
  expect(caseIdx).toBeGreaterThan(-1);

  const endCaseIdx = source.indexOf('END CASE;', caseIdx);
  expect(endCaseIdx).toBeGreaterThan(-1);

  const caseBlock = source.slice(caseIdx, endCaseIdx);

  const branches: string[] = [];
  const whenRegex = /WHEN\s+'([^']+)'/g;
  let match: RegExpExecArray | null;
  while ((match = whenRegex.exec(caseBlock)) !== null) {
    branches.push(match[1]);
  }
  return branches;
}

describe('Bug 2 exploration: status vocabulary drift — notify_stations_on_new_incident.sql', () => {
  const branches = extractStatusChangeCaseBranches();

  it('sanity: the CASE NEW.status block was found and has at least one WHEN branch', () => {
    expect(branches.length).toBeGreaterThan(0);
  });

  it("BUG CONDITION: no WHEN 'ai_routing' branch exists in notify_reporter_on_status_change() — EXPECTED TO FAIL on unfixed code", () => {
    expect(CANONICAL_STATUS_SET.includes('ai_routing')).toBe(true); // sanity: it IS canonical

    // On UNFIXED code: branches == ['assigned', 'in_progress', 'resolved',
    // 'closed', 'rejected'] — no 'ai_routing' branch exists, so incidents
    // transitioning to ai_routing fall through to the generic ELSE message
    // instead of a status-specific one. This assertion FAILS, confirming the
    // bug (Property 4, design.md).
    expect(branches).toContain('ai_routing');
  });

  it.each(['assigned', 'in_progress', 'resolved', 'closed', 'rejected'])(
    "documents the (correct, non-buggy) existing branch for canonical status '%s'",
    (canonicalStatus) => {
      // These five already have their own status-specific message branch
      // today (Preservation scope, 3.4) — included here only to contrast
      // against the missing 'ai_routing' branch above. Expected to PASS even
      // on unfixed code.
      expect(branches).toContain(canonicalStatus);
    }
  );

  it("falls through to the generic ELSE branch for 'ai_routing' today — documents the observable symptom", () => {
    // Confirms the ELSE fallback branch itself exists (it's what 'ai_routing'
    // hits today in the absence of its own WHEN branch).
    const fnIdx = source.indexOf('CREATE OR REPLACE FUNCTION public.notify_reporter_on_status_change');
    const caseIdx = source.indexOf('CASE NEW.status', fnIdx);
    const endCaseIdx = source.indexOf('END CASE;', caseIdx);
    const caseBlock = source.slice(caseIdx, endCaseIdx);

    expect(caseBlock).toMatch(/ELSE\s*\n\s*notification_title\s*:=\s*'📢 Status Update';/);
  });
});
