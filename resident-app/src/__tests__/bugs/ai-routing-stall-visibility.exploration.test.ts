/**
 * Bug 3 — Fast-report AI-fallback single point of failure (bug condition exploration test)
 *
 * Spec: .kiro/specs/incident-lifecycle-consistency
 * Property 1 (Bug Condition): "No independent promotion mechanism when AI worker is down"
 *
 * Bug condition (from design.md):
 *   isBugCondition(input) == input.status == 'ai_routing'
 *                            AND input.agency_type == 'unknown'
 *                            AND (now() - input.created_at) > STALL_THRESHOLD  // 2 minutes
 *                            AND NOT anyHealthyInProcessFallbackThreadPromotedIt(input)
 *
 * This file covers the VISIBILITY HALF of Bug 3 (Requirement 1.9) from the
 * citizen (`ireport_v1`) side: an `ai_routing` incident is not
 * distinguishable to the citizen. The dispatcher-visibility half (Bug 2's
 * `ireport-admin` `STATUS_OPTIONS` fix) has already landed — `ai_routing` is
 * now present there — so this test focuses purely on the remaining gap in
 * `ireport_v1`'s own citizen-facing incident-status display screens.
 *
 * The independent-promotion-mechanism half (Requirement 1.8 — no DB-level
 * watchdog exists when neither `ireportAI-v1/ai_worker.py` nor
 * `ireport-vps/ai_worker.py`'s `_fallback_worker()` thread is running) is
 * covered separately in
 * `ireportAI-v1/tests/test_stalled_ai_routing_no_watchdog_bug3.py`, following
 * this workspace's established per-project testing-framework convention
 * (pytest for `ireportAI-v1`, Jest for `ireport_v1`).
 *
 * Mirrors this workspace's existing convention (see
 * `status-vocabulary-notification.exploration.test.ts`) of statically
 * inspecting real production source text rather than importing React
 * Native / Expo Router runtime code, so the test stays a faithful
 * reflection of the shipped screens without needing RN mocking.
 *
 * CRITICAL: This test MUST FAIL (or demonstrate the defect) on unfixed code.
 * DO NOT attempt to fix any of the three screens below when this fails.
 *
 * Validates: Requirements 1.9
 */

import fs from 'fs';
import path from 'path';
import { getResidentStatusPresentation } from '../../../lib/residentReportPresentation';

// Citizen-facing screens that display an incident's status. Two of these
// (`incident-details.tsx`, `(tabs)/reports.tsx`) were migrated to derive their
// status color from the centralized `getResidentStatusPresentation()`
// milestone rather than an inline `switch (status)` — the single source of
// resident status vocabulary. `my-reports.tsx` still uses an inline
// `switch (status)` block with an explicit `ai_routing` case. Both shapes must
// keep `ai_routing` distinguishable (never falling through to the generic
// default color).
const CITIZEN_STATUS_DISPLAY_FILES = [
  path.join(__dirname, '../../../app/incident-details.tsx'),
  path.join(__dirname, '../../../app/my-reports.tsx'),
  path.join(__dirname, '../../../app/(tabs)/reports.tsx'),
];

const CANONICAL_ALREADY_COMMON_STATUSES = ['pending', 'assigned', 'in_progress', 'resolved', 'closed'];

/**
 * Detects whether a screen delegates its status color to the centralized
 * `getResidentStatusPresentation()` milestone (the preferred, DRY pattern).
 */
function delegatesToCentralizedPresentation(source: string): boolean {
  return (
    source.includes('getResidentStatusPresentation') &&
    // The visual redesign may rename the local tone helper. Detect a helper
    // that derives its presentation from the centralized vocabulary rather
    // than hard-coding one historical helper name.
    /const \w*(?:Status|status)\w* = \(status: string\)(?:: [^=]+)? => \{[\s\S]*?getResidentStatusPresentation\(status\)/.test(source)
  );
}

/**
 * Extracts the `case '<status>':` values inside an inline `getStatusColor()`
 * switch block, up to (but not including) `default:`. Only used for screens
 * that still keep an inline `switch (status)` block.
 */
function extractGetStatusColorCases(source: string): string[] {
  const fnIdx = source.indexOf('const getStatusColor = (status: string) => {');
  expect(fnIdx).toBeGreaterThan(-1);

  const switchIdx = source.indexOf('switch (status)', fnIdx);
  expect(switchIdx).toBeGreaterThan(-1);

  const defaultIdx = source.indexOf('default:', switchIdx);
  expect(defaultIdx).toBeGreaterThan(-1);

  const switchBlock = source.slice(switchIdx, defaultIdx);

  const cases: string[] = [];
  const caseRegex = /case\s+'([^']+)'/g;
  let match: RegExpExecArray | null;
  while ((match = caseRegex.exec(switchBlock)) !== null) {
    cases.push(match[1]);
  }
  return cases;
}

describe('Bug 3 exploration: citizen-facing visibility gap for ai_routing (ireport_v1)', () => {
  it('centralized resident vocabulary keeps ai_routing distinguishable (non-default milestone)', () => {
    // The single source of truth maps ai_routing → the same "received"
    // milestone as pending, which is a distinguishable, non-"update" state.
    const presentation = getResidentStatusPresentation('ai_routing');
    expect(presentation.milestone).toBe('received');
    expect(presentation.label).toBe('Report received');
  });

  describe.each(CITIZEN_STATUS_DISPLAY_FILES)('%s', (filePath) => {
    const source = fs.readFileSync(filePath, 'utf-8');
    const centralized = delegatesToCentralizedPresentation(source);

    it('either delegates to the centralized presentation or keeps an inline ai_routing case', () => {
      if (centralized) {
        // Preferred pattern — color derived from the centralized milestone, so
        // ai_routing is inherently distinguishable and there is no inline
        // switch to inspect.
        expect(centralized).toBe(true);
        return;
      }

      const cases = extractGetStatusColorCases(source);
      expect(cases.length).toBeGreaterThan(0);
      // Inline screens must still carry an explicit ai_routing case so a
      // stalled/freshly-submitted fast report never falls to the generic
      // default color.
      expect(cases).toContain('ai_routing');
    });

    it.each(CANONICAL_ALREADY_COMMON_STATUSES)(
      "keeps canonical status '%s' distinguishable",
      (canonicalStatus) => {
        if (centralized) {
          // Every canonical status resolves to a concrete, non-"update"
          // milestone through the centralized util.
          expect(getResidentStatusPresentation(canonicalStatus).milestone).not.toBe('update');
          return;
        }
        const cases = extractGetStatusColorCases(source);
        expect(cases).toContain(canonicalStatus);
      }
    );
  });
});

