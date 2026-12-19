package com.example.iresponderapp.bugs;

import org.junit.Test;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

/**
 * Bug 2 — Status vocabulary drift across apps (PRESERVATION tests)
 *
 * Spec: .kiro/specs/incident-lifecycle-consistency
 * Property 2 (Preservation): "Existing canonical statuses and their
 * notification branches"
 *
 * These tests capture behavior that is TRUE TODAY on UNFIXED code and that
 * task 7's fix (extending AccomplishedFragment's "ALL" filter to include
 * `pending`/`ai_routing`, and dropping ResponderDetailActivity's legacy
 * `responding`/`completed` checks) MUST NOT regress.
 *
 * They are companions to the bug-condition exploration test in
 * `StatusVocabularyDriftBug2Test.java` (task 5), which demonstrates the
 * OPPOSITE side: the "ALL" filter is currently MISSING `pending` and
 * `ai_routing`, and ResponderDetailActivity still references legacy
 * `responding`/`completed`. That is the bug.
 *
 * This file scopes to the part of Bug 2's Preservation property that is true
 * today in `Ireport` (responder Android app):
 *
 *   3.3 The statuses already common to all apps today that ARE correctly
 *       recognized by this app's own logic continue to process/display
 *       exactly as they do now:
 *         - AccomplishedFragment's "ALL" filter already includes
 *           `assigned, in_progress, resolved, closed, rejected` — these 5
 *           values are unaffected by the fix (which is additive: it only
 *           ADDS `pending`/`ai_routing`, per task 7.3).
 *         - ResponderDetailActivity's canonical status checks
 *           (`equals("assigned")`, `equals("pending")` for the Mark Arrived
 *           button; `equals("resolved")`, `equals("closed")` for hiding the
 *           Accomplish Report button) are canonical-value checks, distinct
 *           from the legacy `responding`/`completed` checks being removed,
 *           and must keep working identically.
 *
 * Both fragments/activities extend Android Fragment/AppCompatActivity, which
 * can't be instantiated in a plain JVM unit test without Robolectric (not a
 * project dependency here — see app/build.gradle.kts, only plain JUnit is
 * wired up for src/test). So — mirroring the same static-inspection
 * convention used by the companion exploration test — this test reads the
 * actual .java files from disk and inspects their real text.
 *
 * Per task 7.7, these exact tests are re-run unmodified after the fix lands
 * and are expected to keep passing (no regression).
 *
 * Run:
 *   gradlew.bat testDebugUnitTest --tests "com.example.iresponderapp.bugs.StatusVocabularyPreservationBug2Test"
 *
 * Validates: Requirements 3.3, 3.4
 */
public class StatusVocabularyPreservationBug2Test {

    private static final String PACKAGE_RELATIVE_DIR =
            "app/src/main/java/com/example/iresponderapp/";

    private static File findMainSourceFile(String filename) {
        File dir = new File(".").getAbsoluteFile();
        for (int i = 0; i < 8 && dir != null; i++) {
            File candidate = new File(dir, PACKAGE_RELATIVE_DIR + filename);
            if (candidate.exists()) {
                return candidate;
            }
            File altCandidate = new File(dir, "src/main/java/com/example/iresponderapp/" + filename);
            if (altCandidate.exists()) {
                return altCandidate;
            }
            dir = dir.getParentFile();
        }
        return null;
    }

    private static String readSource(String filename) throws IOException {
        File file = findMainSourceFile(filename);
        assertNotNull("Could not locate " + filename + " under app/src/main/java/com/example/iresponderapp/ "
                + "by walking up from " + new File(".").getAbsolutePath(), file);
        return new String(Files.readAllBytes(file.toPath()), "UTF-8");
    }

    private static List<String> extractAllFilterStatuses(String source) {
        int commentIdx = source.indexOf("// ALL - load all non-pending statuses");
        assertTrue("Expected to find the '// ALL - load all non-pending statuses' comment "
                + "in AccomplishedFragment.java", commentIdx >= 0);

        int asListIdx = source.indexOf("Arrays.asList(", commentIdx);
        assertTrue("Expected an Arrays.asList(...) call after the ALL-filter comment", asListIdx >= 0);

        int closeParenIdx = source.indexOf(")", asListIdx);
        String argsSlice = source.substring(asListIdx, closeParenIdx + 1);

        List<String> statuses = new ArrayList<>();
        Pattern quoted = Pattern.compile("\"([^\"]+)\"");
        Matcher m = quoted.matcher(argsSlice);
        while (m.find()) {
            statuses.add(m.group(1));
        }
        return statuses;
    }

    // -----------------------------------------------------------------
    // 3.3 — AccomplishedFragment's "ALL" filter: 5 already-present statuses
    // -----------------------------------------------------------------

    @Test
    public void preservation_allFilterAlreadyIncludesFiveCanonicalStatuses_today() throws IOException {
        String source = readSource("AccomplishedFragment.java");
        List<String> allFilterStatuses = extractAllFilterStatuses(source);

        String[] alreadyPresent = {"assigned", "in_progress", "resolved", "closed", "rejected"};
        for (String status : alreadyPresent) {
            assertTrue(
                    "Expected '" + status + "' to already be present in the ALL filter today "
                            + "(this is Preservation scope — must remain present after the fix). "
                            + "Found statuses: " + allFilterStatuses,
                    allFilterStatuses.contains(status)
            );
        }
    }

    @Test
    public void preservation_assignedFilterButton_loadsOnlyAssignedStatus_today() throws IOException {
        String source = readSource("AccomplishedFragment.java");

        int idx = source.indexOf("currentFilterStatus.equals(\"ASSIGNED\")");
        assertTrue("Expected an ASSIGNED-branch check in loadAccomplishedIncidents()", idx >= 0);

        int asListIdx = source.indexOf("Arrays.asList(\"assigned\")", idx);
        assertTrue(
                "Expected the ASSIGNED filter branch to load exactly Arrays.asList(\"assigned\") today "
                        + "(unaffected by the ALL-filter fix)",
                asListIdx >= 0
        );
    }

    @Test
    public void preservation_rejectedFilterButton_loadsOnlyRejectedStatus_today() throws IOException {
        String source = readSource("AccomplishedFragment.java");

        int idx = source.indexOf("currentFilterStatus.equals(\"REJECTED\")");
        assertTrue("Expected a REJECTED-branch check in loadAccomplishedIncidents()", idx >= 0);

        int asListIdx = source.indexOf("Arrays.asList(\"rejected\")", idx);
        assertTrue(
                "Expected the REJECTED filter branch to load exactly Arrays.asList(\"rejected\") today "
                        + "(unaffected by the ALL-filter fix)",
                asListIdx >= 0
        );
    }

    // -----------------------------------------------------------------
    // 3.3 — ResponderDetailActivity canonical status checks (distinct from
    // the legacy responding/completed checks being removed)
    // -----------------------------------------------------------------

    @Test
    public void supportingAssignment_controlsArrivalRegardlessOfPrimaryAgencyProgress() {
        com.example.iresponderapp.supabase.ParticipatingStationAssignment assignment =
                new com.example.iresponderapp.supabase.ParticipatingStationAssignment(
                        1L, "pnp-led-incident", 20, 5, "supporting", "assigned",
                        java.util.Arrays.asList("bfp-1", "bfp-2"), java.util.Collections.emptyList(),
                        java.util.Collections.emptyList(), java.util.Collections.emptyList(), "bfp", null);
        assertTrue(assignment.canMarkArrived("in_progress", "bfp-1"));
        assertTrue(assignment.canMarkArrived("pending", "bfp-1"));
        org.junit.Assert.assertFalse(assignment.canMarkArrived("closed", "bfp-1"));
        org.junit.Assert.assertFalse(assignment.canMarkArrived("assigned", "unassigned-user"));
    }

    @Test
    public void ownContribution_remainsDocumentableWhileResolvedUntilSubmittedOrClosed() {
        com.example.iresponderapp.supabase.ParticipatingStationAssignment assignment =
                new com.example.iresponderapp.supabase.ParticipatingStationAssignment(
                        1L, "incident", 20, 5, "supporting", "in_progress",
                        java.util.Arrays.asList("bfp-1", "bfp-2"), java.util.Collections.singletonList("bfp-1"),
                        java.util.Collections.singletonList("bfp-2"), java.util.Collections.emptyList(), "bfp", null);
        assertTrue(assignment.canDocument("resolved", "bfp-2"));
        org.junit.Assert.assertFalse(assignment.canDocument("resolved", "bfp-1"));
        org.junit.Assert.assertFalse(assignment.canDocument("closed", "bfp-2"));
        org.junit.Assert.assertFalse(assignment.canDocument("in_progress", "unassigned-user"));
    }
}
