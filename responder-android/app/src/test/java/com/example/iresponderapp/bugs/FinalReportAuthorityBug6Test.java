package com.example.iresponderapp.bugs;

import org.junit.Test;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

/**
 * Bug 6 — Two uncoordinated final-documentation-record producers
 * (bug condition exploration test — responder-app half)
 *
 * Spec: .kiro/specs/incident-lifecycle-consistency
 * Property 1 (Bug Condition -> Expected Behavior): "Responder writes
 * final_reports directly; closed transition ungated on completeness" ->
 * "Dispatcher final report is sole authoritative record; closed gated on
 * its completeness"
 *
 * Bug condition (from design.md):
 *   isBugCondition(input) ==
 *     (input.source == ResponderApp AND input.action == WriteFinalRecord
 *      AND input.writesDirectlyToAuthoritativeFinalReportsTable == true)
 *     OR
 *     (input.action == CloseTransition
 *      AND input.gatesOn != DispatcherFinalReportCompleteness)
 *
 * This file targets the responder Android app's half of the bug condition
 * (task 21's first test case), confirmed at that time by direct inspection
 * of Repositories.kt:
 *
 *   - SupabaseUnitReportsRepository.createOrUpdateReport() wrote to
 *     unit_reports, then — unconditionally, with no draft/review gate —
 *     called the private helper createOrUpdateFinalReport(incidentId, userId,
 *     detailsJson), which itself directly SELECTed/INSERTed/UPDATEd the
 *     "final_reports" table (checking for an existing row by incident_id,
 *     then inserting {incident_id, report_details, completed_by_user_id} or
 *     updating {report_details, completed_by_user_id, completed_at}). That
 *     call was wrapped in a try/catch that swallowed any exception ("Log but
 *     don't fail the main operation"), meaning the responder path treated
 *     its own submission as authoritative over final_reports with zero
 *     dispatcher review/gate.
 *
 * FIXED (task 23.1) behavior confirmed by direct inspection of the current
 * Repositories.kt (~lines 1060-1216):
 *
 *   - The private helper createOrUpdateFinalReport(...) has been REMOVED
 *     entirely — it no longer exists anywhere in the file.
 *   - createOrUpdateReport()'s body now calls a new private helper,
 *     upsertFinalReportDraft(incidentId, userId, agency, title, detailsJson),
 *     still wrapped in the same try/catch-and-swallow pattern ("Log but
 *     don't fail the main operation").
 *   - upsertFinalReportDraft(...) targets the "final_report_drafts" table
 *     (not "final_reports") for both its existence-check select and its
 *     insert/update branches, tagging the upserted draft_details with
 *     "source": "responder", the responder's submitted_by_user_id, and
 *     title so the dispatcher UI can distinguish responder-submitted input
 *     (task 23.2). It never references "final_reports" at all.
 *
 * This means the responder app no longer writes directly to the
 * authoritative final_reports table; its submission now feeds the
 * dispatcher's draft/review staging area instead.
 *
 * This file's tests have been updated (task 23.4) to confirm this FIXED
 * state rather than the removed bug condition.
 *
 * SupabaseUnitReportsRepository (Kotlin, uses io.github.jan.supabase which
 * requires an Android/JVM runtime + network client not wired into this
 * project's plain-JUnit src/test setup — see app/build.gradle.kts, and per
 * this workspace's established convention (StatusVocabularyDriftBug2Test),
 * Kotlin/Android classes with framework dependencies are NOT instantiated
 * here. Instead this test reads the real production source text from disk
 * and statically inspects it, so it stays a faithful reflection of
 * production code without needing Robolectric/gradle to actually execute.
 *
 * NOTE: this project's Gradle build has a separate, pre-existing, unrelated
 * compile error (documented in prior tasks in this spec, e.g. 5/6/7.6/7.7/21)
 * that currently prevents `gradlew.bat test` from running at all. This test
 * is therefore verified via direct manual source inspection rather than by
 * actually executing it through Gradle. See task 23.4 report for details.
 *
 * Run (once the unrelated Gradle compile error is resolved):
 *   gradlew.bat testDebugUnitTest --tests "com.example.iresponderapp.bugs.FinalReportAuthorityBug6Test"
 *
 * Validates: Requirements 2.14, 2.15
 */
public class FinalReportAuthorityBug6Test {

    private static final String REPOSITORIES_RELATIVE_PATH =
            "app/src/main/java/com/example/iresponderapp/supabase/Repositories.kt";

    /**
     * Locates Repositories.kt by walking up from the current working
     * directory (which Gradle sets differently depending on whether it's
     * invoked from the project root or the app module), mirroring
     * StatusVocabularyDriftBug2Test's findMainSourceFile helper.
     */
    private static File findRepositoriesFile() {
        File dir = new File(".").getAbsoluteFile();
        for (int i = 0; i < 8 && dir != null; i++) {
            File candidate = new File(dir, REPOSITORIES_RELATIVE_PATH);
            if (candidate.exists()) {
                return candidate;
            }
            File altCandidate = new File(dir,
                    "src/main/java/com/example/iresponderapp/supabase/Repositories.kt");
            if (altCandidate.exists()) {
                return altCandidate;
            }
            dir = dir.getParentFile();
        }
        return null;
    }

    private static String readRepositoriesSource() throws IOException {
        File file = findRepositoriesFile();
        assertNotNull("Could not locate Repositories.kt under "
                        + "app/src/main/java/com/example/iresponderapp/supabase/ by walking up "
                        + "from " + new File(".").getAbsolutePath(),
                file);
        return new String(Files.readAllBytes(file.toPath()), "UTF-8");
    }

    /**
     * Extracts the body of createOrUpdateReport(...) by locating the
     * function's opening signature and its matching closing brace via naive
     * brace-depth counting (sufficient for this well-formed source file).
     */
    private static String extractFunctionBody(String source, String signatureMarker) {
        int sigIdx = source.indexOf(signatureMarker);
        assertTrue("Expected to find function signature containing: " + signatureMarker,
                sigIdx >= 0);

        int bodyStart = source.indexOf('{', sigIdx);
        assertTrue("Expected an opening brace after signature: " + signatureMarker, bodyStart >= 0);

        int depth = 0;
        int i = bodyStart;
        for (; i < source.length(); i++) {
            char c = source.charAt(i);
            if (c == '{') depth++;
            else if (c == '}') {
                depth--;
                if (depth == 0) {
                    break;
                }
            }
        }
        assertTrue("Expected to find matching closing brace for: " + signatureMarker, i < source.length());
        return source.substring(bodyStart, i + 1);
    }

    // -----------------------------------------------------------------
    // Responder submissions must remain individual contributions. The
    // dispatcher owns the final report and publication transition.
    // -----------------------------------------------------------------

    @Test
    public void responderSubmissionUsesAtomicContributionRpc() throws IOException {
        String source = readRepositoriesSource();
        String body = extractFunctionBody(source, "override suspend fun createOrUpdateReport(");
        assertTrue(
                "Responder submission must call the transaction that stores the contribution and completes the author's assignment.",
                body.contains("submit_responder_contribution")
        );
        assertTrue(body.contains("p_incident_id"));
        assertTrue(body.contains("p_details"));
        assertFalse(body.contains("final_report_drafts"));
        assertFalse(body.contains("final_reports"));
    }

    @Test
    public void responderSubmissionDoesNotWriteDispatcherDraftOrFinalReportTables() throws IOException {
        String source = readRepositoriesSource();
        String body = extractFunctionBody(source, "override suspend fun createOrUpdateReport(");
        assertFalse(body.contains("final_report_drafts"));
        assertFalse(body.contains("final_reports"));
        assertTrue(body.contains("submit_responder_contribution"));
    }

    @Test
    public void contributionWriteErrorsPropagateToTheForm() throws IOException {
        String source = readRepositoriesSource();
        String body = extractFunctionBody(source, "override suspend fun createOrUpdateReport(");
        assertTrue(body.contains("client.postgrest.rpc("));
        assertFalse(body.contains("try {"));
        assertFalse(body.contains("catch ("));
    }
}
