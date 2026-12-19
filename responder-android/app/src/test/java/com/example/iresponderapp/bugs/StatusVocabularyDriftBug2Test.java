package com.example.iresponderapp.bugs;

import org.junit.Test;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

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
 * This file targets the responder Android app's two drifted sources named in
 * task 5:
 *   1. AccomplishedFragment.java's "ALL" filter (Arrays.asList(...) inside
 *      loadAccomplishedIncidents()) — omits 'pending' and 'ai_routing'.
 *   2. ResponderDetailActivity.java — still checks legacy 'responding'/
 *      'completed' values that were never canonical and don't exist in the
 *      DB CHECK constraint at all.
 *
 * Both fragments/activities extend Android Fragment/AppCompatActivity, which
 * can't be instantiated in a plain JVM unit test without Robolectric (not a
 * project dependency here — see app/build.gradle.kts, only plain JUnit is
 * wired up for src/test). So — mirroring the workspace's existing convention
 * of reading real production source text for static inspection (see
 * ireport-admin's station-assignment.preservation.test.ts
 * `extractFunctionBody` helper) — this test reads the actual .java files from
 * disk and inspects their real text rather than re-declaring/mocking the
 * logic, so it stays a faithful reflection of production code.
 *
 * CRITICAL: This test MUST FAIL (or demonstrate the defect) on unfixed code.
 * DO NOT attempt to fix AccomplishedFragment.java/ResponderDetailActivity.java
 * when this fails.
 *
 * Run:
 *   gradlew.bat testDebugUnitTest --tests "com.example.iresponderapp.bugs.StatusVocabularyDriftBug2Test"
 *
 * Validates: Requirements 1.4, 1.5, 1.6, 1.7
 */
public class StatusVocabularyDriftBug2Test {

    private static final String PACKAGE_RELATIVE_DIR =
            "app/src/main/java/com/example/iresponderapp/";

    /**
     * Locates a main-sourceset .java file by walking up from the current
     * working directory (which gradle sets differently depending on whether
     * it's invoked from the project root or the app module) until a
     * directory containing app/src/main/java/com/example/iresponderapp/ is
     * found.
     */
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

    /**
     * Extracts the quoted string statuses inside the "ALL" branch's
     * Arrays.asList(...) call in AccomplishedFragment.loadAccomplishedIncidents(),
     * i.e. the block immediately following the "// ALL - load all
     * non-pending statuses" comment.
     */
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
    // AccomplishedFragment.java "ALL" filter — omits pending and ai_routing
    // -----------------------------------------------------------------

    @Test
    public void bugCondition_allFilterOmitsPending_expectedToFailOnUnfixedCode() throws IOException {
        String source = readSource("AccomplishedFragment.java");
        List<String> allFilterStatuses = extractAllFilterStatuses(source);

        // On UNFIXED code: allFilterStatuses == [assigned, in_progress, resolved,
        // closed, rejected] — 'pending' is missing, so this assertion FAILS,
        // confirming the bug (canonical status 'pending' NOT IN this source's
        // recognized status set).
        assertTrue(
                "BUG CONFIRMED: AccomplishedFragment's \"ALL\" filter is missing canonical "
                        + "status 'pending'. Found statuses: " + allFilterStatuses,
                allFilterStatuses.contains("pending")
        );
    }

    @Test
    public void bugCondition_allFilterOmitsAiRouting_expectedToFailOnUnfixedCode() throws IOException {
        String source = readSource("AccomplishedFragment.java");
        List<String> allFilterStatuses = extractAllFilterStatuses(source);

        // On UNFIXED code: 'ai_routing' is missing from the ALL filter's list,
        // so this assertion FAILS, confirming the bug.
        assertTrue(
                "BUG CONFIRMED: AccomplishedFragment's \"ALL\" filter is missing canonical "
                        + "status 'ai_routing'. Found statuses: " + allFilterStatuses,
                allFilterStatuses.contains("ai_routing")
        );
    }

    @Test
    public void documentsOverlap_allFilterIncludesTheFiveAlreadyPresentStatuses() throws IOException {
        // Contrast case (expected to PASS even on unfixed code): these five
        // are already present in the ALL filter today.
        String source = readSource("AccomplishedFragment.java");
        List<String> allFilterStatuses = extractAllFilterStatuses(source);

        String[] alreadyPresent = {"assigned", "in_progress", "resolved", "closed", "rejected"};
        for (String status : alreadyPresent) {
            assertTrue("Expected '" + status + "' to already be present in the ALL filter today",
                    allFilterStatuses.contains(status));
        }
    }

    // -----------------------------------------------------------------
    // ResponderDetailActivity.java — legacy non-canonical status checks
    // -----------------------------------------------------------------

    @Test
    public void bugCondition_stillChecksLegacyRespondingStatus_expectedToFailOnUnfixedCode() throws IOException {
        String source = readSource("ResponderDetailActivity.java");

        // On UNFIXED code: updateStatusTimeline()/other helpers still contain
        // statusLower.equals("responding") checks for a status value that is
        // NOT canonical (not in the 7-value CHECK constraint set at all), so
        // this assertion (expecting the legacy check to be GONE) FAILS,
        // confirming the bug.
        boolean referencesLegacyResponding = source.contains("equals(\"responding\")");
        assertFalse(
                "BUG CONFIRMED: ResponderDetailActivity.java still contains a legacy "
                        + "statusLower.equals(\"responding\") check for a non-canonical status value.",
                referencesLegacyResponding
        );
    }

    @Test
    public void bugCondition_stillChecksLegacyCompletedStatus_expectedToFailOnUnfixedCode() throws IOException {
        String source = readSource("ResponderDetailActivity.java");

        // On UNFIXED code: updateStatusTimeline()/updateAccomplishReportButton()
        // still contain statusLower.equals("completed") checks for a status
        // value that is NOT canonical, so this assertion FAILS, confirming the
        // bug.
        boolean referencesLegacyCompleted = source.contains("equals(\"completed\")");
        assertFalse(
                "BUG CONFIRMED: ResponderDetailActivity.java still contains a legacy "
                        + "statusLower.equals(\"completed\") check for a non-canonical status value.",
                referencesLegacyCompleted
        );
    }
}
