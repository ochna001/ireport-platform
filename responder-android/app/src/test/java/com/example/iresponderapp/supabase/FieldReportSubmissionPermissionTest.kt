package com.example.iresponderapp.supabase

import kotlinx.serialization.json.Json
import org.junit.Assert.*
import org.junit.Test

class FieldReportSubmissionPermissionTest {
    @Test
    fun missingServerDecisionFailsClosed() {
        val permission = Json.decodeFromString<FieldReportSubmissionPermission>("{}")
        assertFalse(permission.submissionAllowed())
        assertFalse(permission.progressAllowed())
        assertFalse(permission.editingAllowed())
        assertFalse(permission.uploadAllowed())
        assertFalse(permission.canAcknowledge)
        assertThrows(IllegalStateException::class.java) { permission.requireSubmissionAllowed() }
    }

    @Test
    fun assignedMemberCanAcknowledgeAndViewButCannotChangeProgressOrReports() {
        val permission = Json.decodeFromString<FieldReportSubmissionPermission>("""
            {"can_submit":false,"is_lead":false,"can_save_draft":false,"can_acknowledge":true,
             "reason":"Only the assigned lead officer can submit the Field Officer Report.",
             "lead_officer_id":"lead-1","station_assignment_id":12}
        """.trimIndent())
        assertFalse(permission.canSaveDraft)
        assertTrue(permission.canAcknowledge)
        assertEquals("lead-1", permission.leadOfficerId)
        assertFalse(permission.submissionAllowed())
        assertFalse(permission.progressAllowed())
        assertFalse(permission.editingAllowed())
        assertFalse(permission.uploadAllowed())
        assertThrows(IllegalStateException::class.java) { permission.requireProgressAllowed() }
        assertThrows(IllegalStateException::class.java) { permission.requireEditingAllowed() }
        assertThrows(IllegalStateException::class.java) { permission.requireUploadAllowed() }
        val error = assertThrows(IllegalStateException::class.java) { permission.requireSubmissionAllowed() }
        assertEquals(permission.reason, error.message)
    }

    @Test
    fun leadMustAlsoHaveCurrentServerSubmissionPermission() {
        val permission = FieldReportSubmissionPermission(
            isLead = true, canSubmit = false, canSaveDraft = true,
            canUpdateProgress = true, canEditReport = true, canUploadMedia = true,
            reason = "Mark yourself as arrived before submitting the Field Officer Report.",
        )
        assertFalse(permission.submissionAllowed())
        assertTrue(permission.progressAllowed())
        assertTrue(permission.editingAllowed())
        assertTrue(permission.uploadAllowed())
        assertThrows(IllegalStateException::class.java) { permission.requireSubmissionAllowed() }
    }

    @Test
    fun inconsistentPermissionCannotAuthorizeNonLead() {
        val permission = FieldReportSubmissionPermission(canSubmit = true, isLead = false,
            canUpdateProgress = true, canEditReport = true, canUploadMedia = true)
        assertFalse(permission.submissionAllowed())
        assertFalse(permission.progressAllowed())
        assertFalse(permission.editingAllowed())
        assertFalse(permission.uploadAllowed())
        assertThrows(IllegalStateException::class.java) { permission.requireSubmissionAllowed() }
    }

    @Test
    fun explicitCurrentLeadDecisionAllowsSubmission() {
        val permission = Json.decodeFromString<FieldReportSubmissionPermission>("""
            {"can_submit":true,"is_lead":true,"can_save_draft":true,"reason":"Ready to submit.",
             "lead_officer_id":"lead-1","station_assignment_id":12}
        """.trimIndent())
        assertTrue(permission.submissionAllowed())
        permission.requireSubmissionAllowed()
    }

    @Test
    fun freshDenialAfterLeadHandoverReplacesAnEarlierAllowedDecision() {
        val oldPermission = FieldReportSubmissionPermission(canSubmit = true, isLead = true, leadOfficerId = "old-lead")
        val currentPermission = FieldReportSubmissionPermission(
            canSubmit = false, isLead = false, canSaveDraft = false, leadOfficerId = "new-lead",
            reason = "Only the currently assigned lead officer can submit the Field Officer Report.",
        )
        assertTrue(oldPermission.submissionAllowed())
        assertFalse(currentPermission.submissionAllowed())
        assertThrows(IllegalStateException::class.java) { currentPermission.requireSubmissionAllowed() }
    }

    @Test
    fun historicalLeadIdentityDoesNotGrantNewWorkOnCompletedAssignment() {
        val permission = FieldReportSubmissionPermission(isLead = true)
        assertFalse(permission.submissionAllowed())
        assertFalse(permission.progressAllowed())
        assertFalse(permission.editingAllowed())
        assertFalse(permission.uploadAllowed())
    }

    @Test
    fun acknowledgmentReceiptDoesNotImplyProgressOrLeadAuthority() {
        val receipt = Json.decodeFromString<AssignmentAcknowledgment>("""
            {"success":true,"acknowledged_at":"2026-10-25T09:00:00Z","station_assignment_id":12}
        """.trimIndent())
        assertTrue(receipt.success)
        assertEquals("2026-10-25T09:00:00Z", receipt.acknowledgedAt)
        assertEquals(12L, receipt.stationAssignmentId)
    }

    @Test fun stationLeadCanDocumentWithoutIncidentWideBackupAuthority() {
        val p = FieldReportSubmissionPermission(isLead=true,canSubmit=true,canEditReport=true,canUpdateProgress=true,canRequestBackup=false)
        assertTrue(p.submissionAllowed()); assertTrue(p.progressAllowed()); assertFalse(p.backupAllowed())
    }
    @Test fun formerLeadCanViewOwnHistoryWithoutRegainingEditing() {
        val p = FieldReportSubmissionPermission(isLead=false,canViewReport=true)
        assertTrue(p.viewAllowed()); assertFalse(p.editingAllowed()); assertFalse(p.submissionAllowed())
    }
    @Test fun originalIncidentLeadCanRequestBackupAfterTeamDocumentation() {
        val p = FieldReportSubmissionPermission(isLead=true,isIncidentLead=true,canRequestBackup=true,canUpdateProgress=false)
        assertTrue(p.backupAllowed()); assertFalse(p.progressAllowed())
    }
    @Test fun legacyServerPayloadRetainsPrimaryLeadBehavior() {
        val p = FieldReportSubmissionPermission(isLead=true,canUpdateProgress=true)
        assertTrue(p.backupAllowed()); assertTrue(p.viewAllowed())
    }
}
