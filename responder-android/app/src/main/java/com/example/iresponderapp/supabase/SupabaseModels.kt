package com.example.iresponderapp.supabase

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

@Serializable
data class ResponderProfile(
    @SerialName("id")
    val id: String,
    @SerialName("display_name")
    val displayName: String?,
    @SerialName("email")
    val email: String?,
    @SerialName("role")
    val role: String,
    @SerialName("agency_id")
    val agencyId: Int?,
    @SerialName("station_id")
    val stationId: Int?,
    @SerialName("phone_number")
    val phoneNumber: String?,
    @SerialName("status")
    val status: String? = "available"  // available, on_duty, busy, off_duty
)

@Serializable
internal data class ProfileAgencyIdRow(
    @SerialName("agency_id")
    val agencyId: Int?
)

@Serializable
internal data class AgencyShortNameRow(
    @SerialName("short_name")
    val shortName: String,
    @SerialName("report_template") val reportTemplate: String? = null,
)

@Serializable
internal data class IncidentIdRow(
    @SerialName("id")
    val id: String
)

@Serializable
data class Agency(
    @SerialName("id")
    val id: Int,
    @SerialName("name")
    val name: String,
    @SerialName("short_name")
    val shortName: String
)

@Serializable
data class AgencyStation(
    @SerialName("id")
    val id: Int,
    @SerialName("agency_id")
    val agencyId: Int,
    @SerialName("name")
    val name: String,
    @SerialName("latitude")
    val latitude: Double,
    @SerialName("longitude")
    val longitude: Double,
    @SerialName("municipality")
    val municipality: String? = null,
    @SerialName("contact_number")
    val contactNumber: String? = null,
    @SerialName("address")
    val address: String? = null
)

@Serializable
data class BackupRequestStatusRow(
    @SerialName("id")
    val id: Long,
    @SerialName("status")
    val status: String
)

@Serializable
data class BackupRequestContext(
    @SerialName("incident_code")
    val incidentCode: String,
    @SerialName("incident_type")
    val incidentType: String,
    @SerialName("location")
    val location: String,
    @SerialName("coordinates")
    val coordinates: String
)

@Serializable
data class BackupRequestInsert(
    @SerialName("incident_id")
    val incidentId: String,
    @SerialName("requested_by")
    val requestedBy: String,
    @SerialName("requested_agency_id")
    val requestedAgencyId: Int,
    @SerialName("requested_station_id")
    val requestedStationId: Int?,
    @SerialName("status")
    val status: String,
    @SerialName("reason")
    val reason: String,
    @SerialName("request_context")
    val requestContext: BackupRequestContext
)

@Serializable
data class IncidentSummary(
    @SerialName("id")
    val id: String,
    @SerialName("incident_reference")
    val incidentReference: String? = null,
    @SerialName("status")
    val status: String,
    @SerialName("agency_type")
    val agencyType: String,
    @SerialName("location_address")
    val locationAddress: String?,
    @SerialName("created_at")
    val createdAt: String,
    @SerialName("first_response_at")
    val firstResponseAt: String? = null,
    @SerialName("resolved_at")
    val resolvedAt: String? = null,
    @SerialName("short_code")
    val shortCode: String? = null,
    @SerialName("description")
    val description: String? = null,
    @SerialName("reporter_name")
    val reporterName: String? = null,
    @SerialName("reporter_age")
    val reporterAge: Int? = null,
    @SerialName("reporter_phone")
    val reporterPhone: String? = null,
    @SerialName("latitude")
    val latitude: Double? = null,
    @SerialName("longitude")
    val longitude: Double? = null,
    @SerialName("media_urls")
    val mediaUrls: List<String>? = null,
    @SerialName("assigned_officer_id")
    val assignedOfficerId: String? = null,
    @SerialName("assigned_officer_ids")
    val assignedOfficerIds: List<String>? = null,
    @SerialName("assigned_station_id")
    val assignedStationId: Int? = null,
    @SerialName("assigned_resource_ids")
    val assignedResourceIds: List<Int>? = null,
    @SerialName("assigned_officer_name")
    val assignedOfficerName: String? = null,
    @SerialName("reporter_id")
    val reporterId: String? = null,
    @SerialName("casualties_category")
    val casualtiesCategory: String? = null,
    @SerialName("casualties_count")
    val casualtiesCount: Int? = null,
    @kotlinx.serialization.Transient
    val myTeamDone: Boolean = false
)

@Serializable
data class IncidentStatusMeta(
    @SerialName("status")
    val status: String? = null,
    @SerialName("first_response_at")
    val firstResponseAt: String? = null,
    @SerialName("latitude")
    val latitude: Double? = null,
    @SerialName("longitude")
    val longitude: Double? = null
)

/**
 * Snapshot of an incident's assignment fields, read just before a terminal
 * status transition so we know which officers and resources to release.
 */
@Serializable
data class TerminalAssignmentSnapshot(
    @SerialName("assigned_officer_id")
    val assignedOfficerId: String? = null,
    @SerialName("assigned_officer_ids")
    val assignedOfficerIds: List<String>? = null,
    @SerialName("assigned_resource_ids")
    val assignedResourceIds: List<Int>? = null
)

@Serializable
data class IncidentReportPermission(
    @SerialName("assigned_officer_id")
    val assignedOfficerId: String? = null
)

/** Fresh, auth-scoped server decision; cached assignment rows never grant submission. */
@Serializable
data class FieldReportSubmissionPermission(
    @SerialName("can_submit") val canSubmit: Boolean = false,
    val reason: String? = null,
    @SerialName("is_lead") val isLead: Boolean = false,
    @SerialName("can_save_draft") val canSaveDraft: Boolean = false,
    @SerialName("can_update_progress") val canUpdateProgress: Boolean = false,
    @SerialName("can_edit_report") val canEditReport: Boolean = false,
    @SerialName("can_upload_media") val canUploadMedia: Boolean = false,
    @SerialName("is_incident_lead") val isIncidentLead: Boolean = false,
    @SerialName("can_request_backup") val canRequestBackup: Boolean? = null,
    @SerialName("can_view_report") val canViewReport: Boolean? = null,
    @SerialName("can_acknowledge") val canAcknowledge: Boolean = false,
    @SerialName("acknowledged_at") val acknowledgedAt: String? = null,
    @SerialName("lead_officer_id") val leadOfficerId: String? = null,
    @SerialName("station_assignment_id") val stationAssignmentId: Long? = null,
) {
    fun backupAllowed(): Boolean = canRequestBackup ?: (isLead && canUpdateProgress)
    fun viewAllowed(): Boolean = canViewReport ?: isLead
    fun submissionAllowed(): Boolean = canSubmit && isLead
    fun progressAllowed(): Boolean = canUpdateProgress && isLead
    fun editingAllowed(): Boolean = canEditReport && isLead
    fun uploadAllowed(): Boolean = canUploadMedia && isLead

    fun requireProgressAllowed() {
        check(progressAllowed()) { "Only the assigned lead responder can update progress. You can view updates and use team chat." }
    }

    fun requireEditingAllowed() {
        check(editingAllowed()) { "Only the assigned lead responder can open or edit the field report." }
    }

    fun requireUploadAllowed() {
        check(uploadAllowed()) { "Only the assigned lead responder can upload field report attachments." }
    }

    fun requireSubmissionAllowed() {
        check(submissionAllowed()) {
            reason?.takeIf { it.isNotBlank() }
                ?: "Only the currently assigned lead officer can submit the Field Officer Report."
        }
    }
}

@Serializable
data class AssignmentAcknowledgment(
    val success: Boolean = false,
    @SerialName("acknowledged_at") val acknowledgedAt: String? = null,
    @SerialName("station_assignment_id") val stationAssignmentId: Long? = null,
)

/**
 * For updating incident assignment
 */
@Serializable
data class IncidentAssignmentUpdate(
    @SerialName("status")
    val status: String,
    @SerialName("assigned_officer_id")
    val assignedOfficerId: String,
    @SerialName("assigned_officer_name")
    val assignedOfficerName: String
)

@Serializable
data class UnitReport(
    @SerialName("id")
    val id: String,
    @SerialName("incident_id")
    val incidentId: String,
    @SerialName("responder_id")
    val responderId: String,
    @SerialName("agency")
    val agency: String,
    @SerialName("title")
    val title: String,
    @SerialName("created_at")
    val createdAt: String,
    @SerialName("updated_at")
    val updatedAt: String,
    @SerialName("details")
    val details: JsonElement
)

/**
 * For inserting a new profile row after sign-up
 */
@Serializable
data class ProfileInsert(
    @SerialName("id")
    val id: String,
    @SerialName("display_name")
    val displayName: String,
    @SerialName("email")
    val email: String,
    @SerialName("role")
    val role: String,
    @SerialName("agency_id")
    val agencyId: Int?,
    @SerialName("station_id")
    val stationId: Int?,
    @SerialName("phone_number")
    val phoneNumber: String?,
    @SerialName("status")
    val status: String = "available"  // New officers default to available
)

/**
 * For inserting a new unit report
 */
@Serializable
data class UnitReportInsert(
    @SerialName("incident_id")
    val incidentId: String,
    @SerialName("responder_id")
    val responderId: String,
    @SerialName("agency")
    val agency: String,
    @SerialName("title")
    val title: String,
    @SerialName("details")
    val details: JsonElement
)

@Serializable
data class IncidentAssignmentIncidentRow(
    @SerialName("incident_id")
    val incidentId: String
)

@Serializable
data class ParticipatingStationAssignment(
    val id: Long,
    @SerialName("incident_id") val incidentId: String,
    @SerialName("station_id") val stationId: Int,
    @SerialName("agency_id") val agencyId: Int,
    val role: String,
    val status: String,
    @SerialName("assigned_officer_ids") val assignedOfficerIds: List<String> = emptyList(),
    @SerialName("completed_officer_ids") val completedOfficerIds: List<String> = emptyList(),
    @SerialName("arrived_officer_ids") val arrivedOfficerIds: List<String> = emptyList(),
    @SerialName("assigned_resource_ids") val assignedResourceIds: List<Int> = emptyList(),
    @SerialName("bfp_engine_number") val bfpEngineNumber: Int? = null,
    @SerialName("pnp_team_number") val pnpTeamNumber: Int? = null,
    @SerialName("operational_released_at") val operationalReleasedAt: String? = null,
    @SerialName("dispatched_at") val dispatchedAt: String? = null,
    @SerialName("created_at") val createdAt: String? = null,
    @kotlinx.serialization.Transient val agencyType: String? = null,
    @kotlinx.serialization.Transient val reportTemplate: String? = null,
) {
    fun isActiveTeam(): Boolean =
        operationalReleasedAt.isNullOrBlank() &&
            status.lowercase() in setOf("accepted", "assigned", "in_progress")

    fun unitLabel(): String? = when {
        bfpEngineNumber != null -> "Engine $bfpEngineNumber"
        pnpTeamNumber != null -> "Patrol Team $pnpTeamNumber"
        else -> null
    }

    constructor(
        id: Long,
        incidentId: String,
        stationId: Int,
        agencyId: Int,
        role: String,
        status: String,
        assignedOfficerIds: List<String>,
        completedOfficerIds: List<String>,
        arrivedOfficerIds: List<String>,
        assignedResourceIds: List<Int>,
        agencyType: String?,
        reportTemplate: String?,
    ) : this(
        id = id,
        incidentId = incidentId,
        stationId = stationId,
        agencyId = agencyId,
        role = role,
        status = status,
        assignedOfficerIds = assignedOfficerIds,
        completedOfficerIds = completedOfficerIds,
        arrivedOfficerIds = arrivedOfficerIds,
        assignedResourceIds = assignedResourceIds,
        bfpEngineNumber = null,
        pnpTeamNumber = null,
        agencyType = agencyType,
        reportTemplate = reportTemplate,
    )
    fun canDocument(incidentStatus: String?, userId: String?): Boolean {
        val incidentStatusLower = incidentStatus?.lowercase() ?: return false
        if (incidentStatusLower in setOf("closed", "rejected", "cancelled")) return false
        if (userId !in assignedOfficerIds || userId in completedOfficerIds) return false
        val statusLower = status.lowercase()
        if (statusLower !in setOf("accepted", "assigned", "in_progress", "completed", "released")) return false
        val isEarlyReleasedLead = role.equals("lead", ignoreCase = true) &&
            (statusLower == "released" || !operationalReleasedAt.isNullOrBlank())
        return userId in arrivedOfficerIds || isEarlyReleasedLead
    }

    fun canMarkArrived(incidentStatus: String?, userId: String?): Boolean =
        incidentStatus != null && incidentStatus.lowercase() !in setOf("closed", "cancelled", "rejected") &&
            userId in assignedOfficerIds && userId !in completedOfficerIds && userId !in arrivedOfficerIds &&
            status in setOf("accepted", "assigned", "in_progress")
}

/**
 * App notification from notifications table
 */
@Serializable
data class AppNotification(
    @SerialName("id")
    val id: Long,
    @SerialName("recipient_id")
    val recipientId: String,
    @SerialName("incident_id")
    val incidentId: String? = null,
    @SerialName("title")
    val title: String,
    @SerialName("body")
    val body: String,
    @SerialName("is_read")
    val isRead: Boolean = false,
    @SerialName("created_at")
    val createdAt: String
)

/**
 * For inserting a new app notification row (id and created_at are server-generated)
 */
@Serializable
data class AppNotificationInsert(
    @SerialName("recipient_id")
    val recipientId: String,
    @SerialName("incident_id")
    val incidentId: String? = null,
    @SerialName("title")
    val title: String,
    @SerialName("body")
    val body: String,
    @SerialName("is_read")
    val isRead: Boolean = false
)

/**
 * Server-side draft for final reports (from final_report_drafts table)
 */
@Serializable
data class FinalReportDraft(
    @SerialName("id")
    val id: Long,
    @SerialName("incident_id")
    val incidentId: String,
    @SerialName("agency_type")
    val agencyType: String,
    @SerialName("author_id")
    val authorId: String? = null,
    @SerialName("draft_details")
    val draftDetails: JsonElement,
    @SerialName("status")
    val status: String = "draft",  // 'draft' or 'ready_for_review'
    @SerialName("created_at")
    val createdAt: String,
    @SerialName("updated_at")
    val updatedAt: String,
    @SerialName("revision")
    val revision: Int = 1
)

/**
 * For inserting/updating a draft
 */
@Serializable
data class FinalReportDraftUpsert(
    @SerialName("incident_id")
    val incidentId: String,
    @SerialName("agency_type")
    val agencyType: String,
    @SerialName("author_id")
    val authorId: String,
    @SerialName("draft_details")
    val draftDetails: JsonElement,
    @SerialName("status")
    val status: String = "draft"
)

/**
 * Lightweight profile read for fetching admin IDs (id + role only)
 */
@Serializable
data class ProfileIdRole(
    @SerialName("id")
    val id: String,
    @SerialName("role")
    val role: String? = null
)

/**
 * For storing push tokens (FCM)
 */
@Serializable
data class PushTokenUpsert(
    @SerialName("token")
    val token: String,
    @SerialName("user_id")
    val userId: String,
    @SerialName("device_id")
    val deviceId: String? = null,
    @SerialName("platform")
    val platform: String = "android",
    @SerialName("app_type")
    val appType: String = "responder",
    @SerialName("updated_at")
    val updatedAt: String
)

@Serializable
data class PersonalNotificationPage(
    val data: List<AppNotification> = emptyList(),
    val total: Long = 0,
    val unreadCount: Int = 0,
    val hasMore: Boolean = false,
    val nextBeforeAt: String? = null,
    val nextBeforeId: Long? = null
)
@Serializable
data class MobileStatusHistory(
    val id: String,
    val status: String,
    val notes: String? = null,
    @SerialName("changed_at") val changedAt: String,
    @SerialName("actor_label") val actorLabel: String = "Actor not recorded"
)
@Serializable
data class MobileIncidentUpdate(
    val id: String,
    @SerialName("update_text") val updateText: String,
    @SerialName("created_at") val createdAt: String,
    val source: String? = null
)
@Serializable
data class MobileIncidentActivity(
    val history: List<MobileStatusHistory> = emptyList(),
    val updates: List<MobileIncidentUpdate> = emptyList()
)
