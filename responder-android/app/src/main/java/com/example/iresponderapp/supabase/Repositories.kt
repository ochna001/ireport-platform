package com.example.iresponderapp.supabase

import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.auth.providers.builtin.Email
import io.github.jan.supabase.postgrest.from
import io.github.jan.supabase.postgrest.postgrest
import io.github.jan.supabase.postgrest.query.Columns
import io.github.jan.supabase.storage.storage
import kotlin.Unit
import kotlin.jvm.functions.Function1
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private suspend fun loadFieldReportSubmissionPermission(
    client: SupabaseClient,
    incidentId: String,
): FieldReportSubmissionPermission {
    runCatching { client.auth.awaitInitialization() }
    check(client.auth.currentUserOrNull()?.id != null) { "Sign in before submitting a field report." }
    return client.postgrest.rpc("get_my_field_report_permission", buildJsonObject {
        put("p_incident_id", incidentId)
    }).decodeAs<FieldReportSubmissionPermission>()
}

interface AuthRepository {
    suspend fun signUpResponder(
        email: String,
        password: String,
        fullName: String,
        phone: String?,
        agencyId: Int?,
        stationId: Int?
    )

    suspend fun signIn(email: String, password: String)

    suspend fun signOut()

    fun getCurrentUserId(): String?
}

interface ResponderProfileRepository {
    suspend fun getCurrentResponderProfile(): ResponderProfile?
    suspend fun updateResponderProfile(profile: ResponderProfile)
    suspend fun updateOfficerStatus(officerId: String, newStatus: String)
}

interface IncidentsRepository {
    suspend fun getAssignedIncidentsForToday(): List<IncidentSummary>
    suspend fun getAssignedIncidentsByStatus(status: String? = null): List<IncidentSummary>
    suspend fun getIncidentById(incidentId: String): IncidentSummary?
    suspend fun getPendingIncidents(): List<IncidentSummary>
    suspend fun getIncidentsByStatusList(statuses: List<String>): List<IncidentSummary>
    suspend fun updateIncidentStatus(incidentId: String, newStatus: String)
    suspend fun assignIncident(incidentId: String, officerId: String, officerName: String)
    suspend fun markArrived(incidentKey: String, latitude: Double, longitude: Double, thresholdMeters: Double)
    suspend fun getRespondersForAgencyAndLocation(agencyId: Int, location: String): List<ResponderProfile>
}

interface UnitReportsRepository {
    suspend fun getReportsByAgency(agency: String): List<UnitReport>
    suspend fun getAllMyReports(): List<UnitReport>
    suspend fun getReportByIncidentId(incidentId: String): UnitReport?
    suspend fun createOrUpdateReport(incidentId: String, agency: String, title: String, details: Map<String, Any>)
}

class SupabaseAuthRepository(
    private val client: SupabaseClient
) : AuthRepository {

    override suspend fun signUpResponder(
        email: String,
        password: String,
        fullName: String,
        phone: String?,
        agencyId: Int?,
        stationId: Int?
    ) {
        // Just create auth user - profile will be created after OTP verification
        // When email confirmation is enabled, this sends an OTP to the user's email
        val user = client.auth.signUpWith(Email) {
            this.email = email.trim().lowercase()
            this.password = password
            data = buildJsonObject {
                put("full_name", fullName)
                put("phone_number", phone)
            }
        }
        if (user?.identities?.isEmpty() == true) {
            throw IllegalStateException("This email is already registered. Try signing in.")
        }
        // Note: Profile creation is deferred to after OTP verification
        // because the user is not yet authenticated (no session token)
    }

    /**
     * Verify OTP code sent to email during signup
     */
    suspend fun verifyOtp(email: String, token: String) {
        client.auth.verifyEmailOtp(
            type = io.github.jan.supabase.auth.OtpType.Email.EMAIL,
            email = email,
            token = token
        )
    }

    /**
     * Resend OTP code to email
     */
    suspend fun resendOtp(email: String) {
        client.auth.resendEmail(
            type = io.github.jan.supabase.auth.OtpType.Email.SIGNUP,
            email = email
        )
    }

    /**
     * Create profile after OTP verification (user is now authenticated)
     */
    suspend fun createProfileAfterVerification(fullName: String, phone: String?) {
        val userId = client.auth.currentUserOrNull()?.id
            ?: throw Exception("No authenticated user found")
        val userEmail = client.auth.currentUserOrNull()?.email
            ?: throw Exception("No email found for user")

        client.from("profiles")
            .upsert(
                ProfileInsert(
                    id = userId,
                    displayName = fullName,
                    email = userEmail,
                    role = "Field Officer",
                    agencyId = null,
                    stationId = null,
                    phoneNumber = phone
                )
            ) {
                onConflict = "id"
            }
    }

    override suspend fun signIn(email: String, password: String) {
        client.auth.signInWith(Email) {
            this.email = email
            this.password = password
        }
        
        // Validate that the user is a Field Officer
        val userId = client.auth.currentUserOrNull()?.id
            ?: throw Exception("Authentication failed")
        
        val profile = client.from("profiles")
            .select() {
                filter {
                    eq("id", userId)
                }
            }
            .decodeSingleOrNull<ResponderProfile>()
        
        if (profile == null) {
            client.auth.signOut()
            throw Exception("Profile not found. Please complete your registration.")
        }
        
        if (profile.role != "Field Officer") {
            client.auth.signOut()
            // If the officer exists but hasn't been assigned yet, provide a clear message
            if (profile.agencyId == null || profile.stationId == null) {
                throw Exception("Your account is pending admin assignment. Please wait for your agency/station assignment before logging in.")
            }
            throw Exception("Access denied. This app is for Field Officers only. Chiefs and Desk Officers should use the web dashboard.")
        }
    }

    override suspend fun signOut() {
        client.auth.signOut()
    }

    override fun getCurrentUserId(): String? {
        return client.auth.currentUserOrNull()?.id
    }

    /**
     * Java-friendly sign-in helper
     */
    fun signInAsync(
        email: String,
        password: String,
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                signIn(email, password)
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(Unit)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    /**
     * Java-friendly sign-up helper
     */
    fun signUpResponderAsync(
        email: String,
        password: String,
        fullName: String,
        phone: String?,
        agencyId: Int?,
        stationId: Int?,
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                signUpResponder(email, password, fullName, phone, agencyId, stationId)
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(Unit)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    /**
     * Java-friendly sign-out helper
     */
    fun signOutAsync(
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                signOut()
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(Unit)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    /**
     * Java-friendly OTP verification helper
     */
    fun verifyOtpAsync(
        email: String,
        token: String,
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                verifyOtp(email, token)
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(Unit)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    /**
     * Java-friendly resend OTP helper
     */
    fun resendOtpAsync(
        email: String,
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                resendOtp(email)
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(Unit)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    /**
     * Java-friendly profile creation after verification helper
     */
    fun createProfileAfterVerificationAsync(
        fullName: String,
        phone: String?,
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                createProfileAfterVerification(fullName, phone)
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(Unit)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }
}

class SupabaseResponderProfileRepository(
    private val client: SupabaseClient
) : ResponderProfileRepository {

    override suspend fun getCurrentResponderProfile(): ResponderProfile? {
        val userId = client.auth.currentUserOrNull()?.id ?: return null

        val results = client.from("profiles")
            .select(
                columns = Columns.list(
                    "id",
                    "display_name",
                    "email",
                    "role",
                    "agency_id",
                    "station_id",
                    "phone_number",
                    "status"
                )
            ) {
                filter {
                    eq("id", userId)
                }
            }
            .decodeList<ResponderProfile>()

        return results.firstOrNull()
    }

    private suspend fun getAgencyByIdInternal(agencyId: Int): Agency? {
        val results = client.from("agencies")
            .select(
                columns = Columns.list(
                    "id",
                    "name",
                    "short_name"
                )
            ) {
                filter { eq("id", agencyId) }
            }
            .decodeList<Agency>()
        return results.firstOrNull()
    }

    private suspend fun getStationByIdInternal(stationId: Int): AgencyStation? {
        val results = client.from("agency_stations")
            .select(
                columns = Columns.list(
                    "id",
                    "agency_id",
                    "name",
                    "latitude",
                    "longitude",
                    "contact_number",
                    "address"
                )
            ) {
                filter { eq("id", stationId) }
            }
            .decodeList<AgencyStation>()
        return results.firstOrNull()
    }

    /**
     * Java-friendly helper to load agency details by id
     */
    fun loadAgencyAsync(
        agencyId: Int,
        onSuccess: Function1<Agency?, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val agency = getAgencyByIdInternal(agencyId)
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(agency)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    /**
     * Java-friendly helper to load station details by id
     */
    fun loadStationAsync(
        stationId: Int,
        onSuccess: Function1<AgencyStation?, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val station = getStationByIdInternal(stationId)
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(station)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    override suspend fun updateResponderProfile(profile: ResponderProfile) {
        // The edit screen only owns contact details. Admin may update the assignment while it is open.
        client.from("profiles")
            .update(
                {
                    set("display_name", profile.displayName)
                    set("phone_number", profile.phoneNumber)
                }
            ) {
                filter {
                    eq("id", profile.id)
                }
            }
    }

    /**
     * Java-friendly helper to load current profile
     */
    fun loadCurrentProfileAsync(
        onSuccess: Function1<ResponderProfile?, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val profile = getCurrentResponderProfile()
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(profile)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    /**
     * Java-friendly helper to update profile
     */
    fun updateProfileAsync(
        profile: ResponderProfile,
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                updateResponderProfile(profile)
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(Unit)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }
    
    override suspend fun updateOfficerStatus(officerId: String, newStatus: String) {
        client.from("profiles")
            .update({
                set("status", newStatus)
            }) {
                filter {
                    eq("id", officerId)
                }
            }
    }
    
    /**
     * Java-friendly helper to update officer status (manual: on_duty/off_duty/available)
     */
    fun updateOfficerStatusAsync(
        newStatus: String,
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val userId = client.auth.currentUserOrNull()?.id
                    ?: throw Exception("User not authenticated")
                updateOfficerStatus(userId, newStatus)
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(Unit)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }
}

class SupabaseIncidentsRepository(
    private val client: SupabaseClient
) : IncidentsRepository {

    /** Resolve the authenticated responder's agency; never trust a caller-supplied agency. */
    private suspend fun currentAgencyType(): String? {
        val userId = client.auth.currentUserOrNull()?.id ?: return null
        val profile = client.from("profiles").select(
            columns = Columns.list("agency_id")
        ) { filter { eq("id", userId) } }.decodeList<ProfileAgencyIdRow>()
            .firstOrNull()
        val agencyId = profile?.agencyId ?: return null
        val agencies = client.from("agencies").select(
            columns = Columns.list("short_name")
        ) { filter { eq("id", agencyId) } }.decodeList<AgencyShortNameRow>()
        return agencies.firstOrNull()?.shortName?.trim()?.lowercase()
            ?.let { if (it == "pdrrmo") "mdrrmo" else it }
    }

    private suspend fun currentUserIdReady(): String? {
        runCatching { client.auth.awaitInitialization() }
        return client.auth.currentUserOrNull()?.id
    }

    suspend fun getMyStationAssignment(incidentId: String): ParticipatingStationAssignment? {
        val userId = currentUserIdReady() ?: return null
        val rows = client.from("incident_station_assignments").select(columns = Columns.list(
            "id", "incident_id", "station_id", "agency_id", "role", "status",
            "assigned_officer_ids", "completed_officer_ids", "arrived_officer_ids", "assigned_resource_ids",
            "bfp_engine_number", "pnp_team_number", "operational_released_at", "dispatched_at", "created_at",
        )) {
            filter {
                eq("incident_id", incidentId)
                contains("assigned_officer_ids", listOf(userId))
                isIn("status", listOf("accepted", "assigned", "in_progress", "completed", "released"))
            }
        }.decodeList<ParticipatingStationAssignment>()
        if (rows.isEmpty()) return null
        val statusRank = mapOf("in_progress" to 0, "assigned" to 1, "accepted" to 2, "completed" to 3, "released" to 4)
        val assignment = rows.sortedWith(
            compareBy<ParticipatingStationAssignment>(
                { if (it.isActiveTeam()) 0 else 1 },
                { statusRank[it.status.lowercase()] ?: 5 },
                { if (it.role.equals("lead", true)) 0 else 1 },
                { -it.id }
            )
        ).first()
        val agency = client.from("agencies").select(columns = Columns.list("short_name", "report_template")) {
            filter { eq("id", assignment.agencyId) }
        }.decodeList<AgencyShortNameRow>().firstOrNull()
        val code = agency?.shortName?.trim()?.lowercase()
        return assignment.copy(agencyType = if (code == "pdrrmo") "mdrrmo" else code, reportTemplate = agency?.reportTemplate)
    }

    fun loadMyStationAssignmentAsync(
        incidentId: String,
        onSuccess: Function1<ParticipatingStationAssignment?, Unit>,
        onError: Function1<Throwable, Unit>,
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val assignment = getMyStationAssignment(incidentId)
                withContext(Dispatchers.Main) { onSuccess.invoke(assignment) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }

    private suspend fun isAssignedToCurrentResponder(incidentId: String): Boolean {
        val userId = currentUserIdReady() ?: return false
        val stationAssignments = client.from("incident_station_assignments").select(
            columns = Columns.list("incident_id")
        ) {
            filter {
                eq("incident_id", incidentId)
                contains("assigned_officer_ids", listOf(userId))
                isIn("status", listOf("accepted", "assigned", "in_progress", "completed", "released"))
            }
        }.decodeList<IncidentAssignmentIncidentRow>()
        if (stationAssignments.isNotEmpty()) return true

        // Compatibility path for incidents not yet backfilled by the workflow migration.
        val agencyType = currentAgencyType() ?: return false
        val rows = client.from("incidents").select(
            columns = Columns.list("id")
        ) {
            filter {
                eq("id", incidentId)
                eq("agency_type", agencyType)
                or {
                    eq("assigned_officer_id", userId)
                    contains("assigned_officer_ids", listOf(userId))
                }
            }
        }.decodeList<IncidentIdRow>()
        return rows.isNotEmpty()
    }

    private suspend fun getMyStationAssignmentSummaries(userId: String): List<ParticipatingStationAssignment> {
        return client.from("incident_station_assignments").select(
            columns = Columns.list(
                "id", "incident_id", "station_id", "agency_id", "role", "status",
                "assigned_officer_ids", "completed_officer_ids", "arrived_officer_ids",
                "assigned_resource_ids", "operational_released_at"
            )
        ) {
            filter {
                contains("assigned_officer_ids", listOf(userId))
                isIn("status", listOf("accepted", "assigned", "in_progress", "completed", "released"))
            }
        }.decodeList<ParticipatingStationAssignment>()
    }

    private suspend fun getAuthorizedIncidentIds(userId: String): List<String> {
        val stationAssignments = getMyStationAssignmentSummaries(userId).map { it.incidentId }

        // Keep old single-station records usable until the backfill is applied.
        val agencyType = currentAgencyType()
        val legacyAssignments = if (agencyType.isNullOrBlank()) emptyList() else client.from("incidents").select(
            columns = Columns.list("id")
        ) {
            filter {
                eq("agency_type", agencyType)
                or {
                    eq("assigned_officer_id", userId)
                    contains("assigned_officer_ids", listOf(userId))
                }
            }
        }.decodeList<IncidentIdRow>().map { it.id }
        return (stationAssignments + legacyAssignments).distinct()
    }

    override suspend fun getAssignedIncidentsForToday(): List<IncidentSummary> {
        val userId = currentUserIdReady() ?: return emptyList()
        val stationRows = getMyStationAssignmentSummaries(userId)
        val assignedIncidentIds = getAuthorizedIncidentIds(userId)
        if (assignedIncidentIds.isEmpty()) return emptyList()

        val activeStationIncidentIds = stationRows
            .filter { it.isActiveTeam() && !it.completedOfficerIds.contains(userId) }
            .map { it.incidentId }
            .toSet()
        val allStationIncidentIds = stationRows.map { it.incidentId }.toSet()

        android.util.Log.d("IncidentsRepo", "getAssignedIncidentsForToday: userId=$userId")

        val results = client.from("incidents")
            .select(
                columns = Columns.list(
                    "id",
                    "status",
                    "agency_type",
                    "location_address",
                    "created_at",
                    "first_response_at",
                    "resolved_at",
                    "short_code",
                    "incident_reference",
                    "description",
                    "reporter_name",
                    "latitude",
                    "longitude",
                    "media_urls"
                )
            ) {
                filter {
                    isIn("id", assignedIncidentIds)
                }
            }
            .decodeList<IncidentSummary>()
            .map { incident ->
                val teamDone = allStationIncidentIds.contains(incident.id) && !activeStationIncidentIds.contains(incident.id)
                incident.copy(myTeamDone = teamDone)
            }
            .sortedByDescending { it.createdAt ?: "" }

        android.util.Log.d("IncidentsRepo", "getAssignedIncidentsForToday: Found ${results.size} incidents")
        return results
    }

    override suspend fun getAssignedIncidentsByStatus(status: String?): List<IncidentSummary> {
        val userId = currentUserIdReady()
        if (userId == null) {
            android.util.Log.w("IncidentsRepo", "getAssignedIncidentsByStatus: No user ID found")
            return emptyList()
        }
        val stationRows = getMyStationAssignmentSummaries(userId)
        val assignedIncidentIds = getAuthorizedIncidentIds(userId)
        if (assignedIncidentIds.isEmpty()) return emptyList()

        val activeStationIncidentIds = stationRows
            .filter { it.isActiveTeam() && !it.completedOfficerIds.contains(userId) }
            .map { it.incidentId }
            .toSet()
        val allStationIncidentIds = stationRows.map { it.incidentId }.toSet()

        // For the Alerts tab (status == null), show only incidents where this responder's team is still active.
        val targetIncidentIds = if (status == null) {
            assignedIncidentIds.filter { id ->
                !allStationIncidentIds.contains(id) || activeStationIncidentIds.contains(id)
            }
        } else {
            assignedIncidentIds
        }
        if (targetIncidentIds.isEmpty()) return emptyList()

        android.util.Log.d("IncidentsRepo", "getAssignedIncidentsByStatus: userId=$userId, status=$status")

        val results = client.from("incidents")
            .select(
                columns = Columns.list(
                    "id",
                    "status",
                    "agency_type",
                    "location_address",
                    "created_at",
                    "first_response_at",
                    "resolved_at",
                    "short_code",
                    "incident_reference",
                    "latitude",
                    "longitude",
                    "description"
                )
            ) {
                filter {
                    isIn("id", targetIncidentIds)
                    if (status != null) {
                        eq("status", status)
                    } else {
                        isIn("status", listOf("assigned", "in_progress", "responding"))
                    }
                }
            }
            .decodeList<IncidentSummary>()
            .sortedByDescending { it.createdAt ?: "" }

        android.util.Log.d("IncidentsRepo", "getAssignedIncidentsByStatus: Found ${results.size} incidents")
        return results
    }

    override suspend fun getIncidentById(incidentId: String): IncidentSummary? {
        currentUserIdReady() ?: return null
        if (!isAssignedToCurrentResponder(incidentId)) return null
        val results = client.from("incidents")
            .select(
                columns = Columns.list(
                    "id",
                    "status",
                    "agency_type",
                    "location_address",
                    "created_at",
                    "first_response_at",
                    "resolved_at",
                    "short_code",
                    "incident_reference",
                    "description",
                    "reporter_name",
                    "latitude",
                    "longitude",
                    "media_urls",
                    "assigned_officer_id",
                    "assigned_officer_ids",
                    "assigned_station_id",
                    "assigned_resource_ids",
                    "reporter_id",
                    "reporter_age",
                    "reporter_phone",
                    "casualties_category",
                    "casualties_count"
                )
            ) {
                filter {
                    eq("id", incidentId)
                }
            }
            .decodeList<IncidentSummary>()

        return results.firstOrNull()
    }

    override suspend fun getPendingIncidents(): List<IncidentSummary> {
        // An unassigned pending row is not actionable by a responder.
        return getAssignedIncidentsByStatus("pending")
    }

    override suspend fun updateIncidentStatus(incidentId: String, newStatus: String) {
        loadFieldReportSubmissionPermission(client, incidentId).requireProgressAllowed()
        require(isAssignedToCurrentResponder(incidentId)) {
            "Incident is not assigned to this responder."
        }
        when (newStatus) {
            "resolved" -> client.postgrest.rpc(
            "complete_my_station_assignment",
                kotlinx.serialization.json.buildJsonObject {
                    put("p_incident_id", kotlinx.serialization.json.JsonPrimitive(incidentId))
                }
            )
            "responding", "in_progress" -> client.postgrest.rpc(
                "update_my_station_progress",
                kotlinx.serialization.json.buildJsonObject {
                    put("p_incident_id", kotlinx.serialization.json.JsonPrimitive(incidentId))
                    put("p_new_status", kotlinx.serialization.json.JsonPrimitive(newStatus))
                }
            )
            "closed" -> throw IllegalArgumentException("Only an Admin can close an incident after publishing its final report.")
            else -> throw IllegalArgumentException("Responders can only update their own assignment progress.")
        }
    }

    override suspend fun getIncidentsByStatusList(statuses: List<String>): List<IncidentSummary> {
        val userId = client.auth.currentUserOrNull()?.id ?: return emptyList()
        val assignedIncidentIds = getAuthorizedIncidentIds(userId)
        if (assignedIncidentIds.isEmpty()) return emptyList()
        return client.from("incidents")
            .select() {
                filter {
                    isIn("id", assignedIncidentIds)
                    isIn("status", statuses)
                }
            }
            .decodeList<IncidentSummary>()
    }

    override suspend fun assignIncident(incidentId: String, officerId: String, officerName: String) {
        throw UnsupportedOperationException("Dispatch assignments must be created by an authorized station dispatcher.")
    }

    override suspend fun getRespondersForAgencyAndLocation(agencyId: Int, location: String): List<ResponderProfile> {
        return client.from("profiles")
            .select() {
                filter {
                    eq("agency_id", agencyId)
                    eq("role", "Field Officer")
                }
            }
            .decodeList<ResponderProfile>()
    }

    /**
     * Java-friendly helper for loading today's assigned incidents.
     */
    fun loadAssignedIncidentsForToday(
        onSuccess: Function1<List<IncidentSummary>, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val incidents = getAssignedIncidentsForToday()
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(incidents)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    /**
     * Java-friendly helper for loading assigned incidents by status
     */
    fun loadAssignedIncidentsByStatusAsync(
        status: String?,
        onSuccess: Function1<List<IncidentSummary>, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val incidents = getAssignedIncidentsByStatus(status)
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(incidents)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    /**
     * Java-friendly helper for loading pending incidents
     */
    fun loadPendingIncidentsAsync(
        onSuccess: Function1<List<IncidentSummary>, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val incidents = getPendingIncidents()
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(incidents)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    /**
     * Java-friendly helper for loading incident by ID
     */
    fun loadIncidentByIdAsync(
        incidentId: String,
        onSuccess: Function1<IncidentSummary?, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val incident = getIncidentById(incidentId)
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(incident)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    /**
     * Java-friendly helper for updating incident status
     */
    fun updateIncidentStatusAsync(
        incidentId: String,
        newStatus: String,
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                updateIncidentStatus(incidentId, newStatus)
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(Unit)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    /**
     * Java-friendly helper for assigning incident
     */
    fun assignIncidentAsync(
        incidentId: String,
        officerId: String,
        officerName: String,
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                assignIncident(incidentId, officerId, officerName)
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(Unit)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    /**
     * Java-friendly helper for loading incidents by status list
     */
    fun loadIncidentsByStatusListAsync(
        statuses: List<String>,
        onSuccess: Function1<List<IncidentSummary>, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val incidents = getIncidentsByStatusList(statuses)
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(incidents)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    /**
     * Java-friendly helper for getting responders
     */
    fun loadRespondersForAgencyAsync(
        agencyId: Int,
        location: String,
        onSuccess: Function1<List<ResponderProfile>, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val responders = getRespondersForAgencyAndLocation(agencyId, location)
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(responders)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    fun acknowledgeAssignmentAsync(
        incidentId: String,
        onSuccess: Function1<AssignmentAcknowledgment, Unit>,
        onError: Function1<Throwable, Unit>,
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val receipt = client.postgrest.rpc("acknowledge_my_incident_assignment", buildJsonObject {
                    put("p_incident_id", incidentId)
                }).decodeAs<AssignmentAcknowledgment>()
                check(receipt.success) { "Assignment acceptance was not confirmed. Please retry." }
                withContext(Dispatchers.Main) { onSuccess.invoke(receipt) }
            } catch (error: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(error) }
            }
        }
    }

    override suspend fun markArrived(incidentKey: String, latitude: Double, longitude: Double, thresholdMeters: Double) {
        loadFieldReportSubmissionPermission(client, incidentKey).requireProgressAllowed()
        require(isAssignedToCurrentResponder(incidentKey)) {
            "Incident is not assigned to this responder."
        }
        client.postgrest.rpc(
            "update_my_station_progress",
            kotlinx.serialization.json.buildJsonObject {
                put("p_incident_id", kotlinx.serialization.json.JsonPrimitive(incidentKey))
                put("p_new_status", kotlinx.serialization.json.JsonPrimitive("responding"))
                put("p_latitude", kotlinx.serialization.json.JsonPrimitive(latitude))
                put("p_longitude", kotlinx.serialization.json.JsonPrimitive(longitude))
            }
        )
    }

    fun markArrivedAsync(
        incidentKey: String,
        latitude: Double,
        longitude: Double,
        thresholdMeters: Double,
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                markArrived(incidentKey, latitude, longitude, thresholdMeters)
                withContext(Dispatchers.Main) { onSuccess.invoke(Unit) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }
}

class SupabaseUnitReportsRepository(
    private val client: SupabaseClient
) : UnitReportsRepository {

    suspend fun getFieldReportSubmissionPermission(incidentId: String): FieldReportSubmissionPermission =
        loadFieldReportSubmissionPermission(client, incidentId)

    fun loadFieldReportSubmissionPermissionAsync(
        incidentId: String,
        onSuccess: Function1<FieldReportSubmissionPermission, Unit>,
        onError: Function1<Throwable, Unit>,
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val permission = getFieldReportSubmissionPermission(incidentId)
                withContext(Dispatchers.Main) { onSuccess.invoke(permission) }
            } catch (error: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(error) }
            }
        }
    }

    override suspend fun getReportsByAgency(agency: String): List<UnitReport> {
        runCatching { client.auth.awaitInitialization() }
        val userId = client.auth.currentUserOrNull()?.id ?: return emptyList()

        return client.from("unit_reports")
            .select() {
                filter {
                    eq("responder_id", userId)
                    eq("agency", agency)
                }
            }
            .decodeList<UnitReport>()
    }

    override suspend fun getAllMyReports(): List<UnitReport> {
        runCatching { client.auth.awaitInitialization() }
        val userId = client.auth.currentUserOrNull()?.id ?: return emptyList()

        return client.from("unit_reports")
            .select() {
                filter {
                    eq("responder_id", userId)
                }
            }
            .decodeList<UnitReport>()
    }

    override suspend fun getReportByIncidentId(incidentId: String): UnitReport? {
        runCatching { client.auth.awaitInitialization() }
        val userId = client.auth.currentUserOrNull()?.id ?: return null

        val results = client.from("unit_reports")
            .select() {
                filter {
                    eq("incident_id", incidentId)
                    eq("responder_id", userId)
                }
            }
            .decodeList<UnitReport>()

        return results.firstOrNull()
    }

    override suspend fun createOrUpdateReport(
        incidentId: String,
        agency: String,
        title: String,
        details: Map<String, Any>
    ) {
        // Re-read the server even after the form's pre-upload check. A lead
        // handover, revoked assignment or reconnect must not reuse old access.
        loadFieldReportSubmissionPermission(client, incidentId).requireSubmissionAllowed()

        com.example.iresponderapp.util.ReportInputRules.submissionError(agency, details)?.let {
            throw IllegalArgumentException(it)
        }

        fun toJson(value: Any?): kotlinx.serialization.json.JsonElement = when (value) {
            null, org.json.JSONObject.NULL -> kotlinx.serialization.json.JsonNull
            is kotlinx.serialization.json.JsonElement -> value
            is String -> kotlinx.serialization.json.JsonPrimitive(value)
            is Number -> kotlinx.serialization.json.JsonPrimitive(value)
            is Boolean -> kotlinx.serialization.json.JsonPrimitive(value)
            is org.json.JSONObject -> {
                val map = LinkedHashMap<String, kotlinx.serialization.json.JsonElement>()
                val keys = value.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    map[k] = toJson(value.opt(k))
                }
                kotlinx.serialization.json.JsonObject(map)
            }
            is org.json.JSONArray -> kotlinx.serialization.json.JsonArray(
                (0 until value.length()).map { idx -> toJson(value.opt(idx)) }
            )
            is Map<*, *> -> kotlinx.serialization.json.JsonObject(
                value.entries.associate { (key, nested) -> key.toString() to toJson(nested) }
            )
            is Iterable<*> -> kotlinx.serialization.json.JsonArray(value.map { nested -> toJson(nested) })
            is Array<*> -> kotlinx.serialization.json.JsonArray(value.map { nested -> toJson(nested) })
            else -> kotlinx.serialization.json.JsonPrimitive(value.toString())
        }

        val detailsJson = kotlinx.serialization.json.JsonObject(details.mapValues { (key, value) ->
            if (key in setOf("media_urls", "suspects_data", "victims_data", "patients", "patients_data") && value is String) {
                runCatching { kotlinx.serialization.json.Json.parseToJsonElement(value) }.getOrElse { toJson(value) }
            } else {
                toJson(value)
            }
        })

        // Contribution storage and this responder's assignment completion are
        // committed together. The server upserts with a stable incident/user
        // key, making a retry safe after a lost response.
        client.postgrest.rpc(
            "submit_responder_contribution",
            kotlinx.serialization.json.buildJsonObject {
                put("p_incident_id", kotlinx.serialization.json.JsonPrimitive(incidentId))
                put("p_agency", kotlinx.serialization.json.JsonPrimitive(agency))
                put("p_title", kotlinx.serialization.json.JsonPrimitive(title))
                put("p_details", detailsJson)
            }
        )
    }

    /**
     * Java-friendly helper to load all reports
     */
    fun loadAllMyReportsAsync(
        onSuccess: Function1<List<UnitReport>, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val reports = getAllMyReports()
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(reports)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    /**
     * Java-friendly helper to load reports by agency
     */
    fun loadReportsByAgencyAsync(
        agency: String,
        onSuccess: Function1<List<UnitReport>, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val reports = getReportsByAgency(agency)
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(reports)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    /**
     * Java-friendly helper to load report by incident ID
     */
    fun loadReportByIncidentIdAsync(
        incidentId: String,
        onSuccess: Function1<UnitReport?, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val report = getReportByIncidentId(incidentId)
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(report)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }

    /**
     * Java-friendly helper to create or update report
     */
    fun createOrUpdateReportAsync(
        incidentId: String,
        agency: String,
        title: String,
        details: Map<String, Any>,
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                createOrUpdateReport(incidentId, agency, title, details)
                withContext(Dispatchers.Main) {
                    onSuccess.invoke(Unit)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    onError.invoke(t)
                }
            }
        }
    }
}

// ============================================================
// NOTIFICATIONS REPOSITORY
// ============================================================

interface NotificationsRepository {
    suspend fun getUnreadNotifications(): List<AppNotification>
    suspend fun getAllNotifications(): List<AppNotification>
    suspend fun getUnreadCount(): Int
    suspend fun markAsRead(notificationId: Long)
    suspend fun markAllAsRead()
}

class SupabaseNotificationsRepository(
    private val client: SupabaseClient
) : NotificationsRepository {

    private suspend fun page(at: String? = null, id: Long? = null, limit: Int = 100): PersonalNotificationPage {
        return client.postgrest.rpc("get_my_notifications", buildJsonObject {
            put("p_limit", limit)
            if (at != null) put("p_before_at", at)
            if (id != null) put("p_before_id", id)
        }).decodeAs<PersonalNotificationPage>()
    }

    override suspend fun getUnreadNotifications(): List<AppNotification> = getAllNotifications().filter { !it.isRead }

    override suspend fun getAllNotifications(): List<AppNotification> {
        if (client.auth.currentUserOrNull() == null) return emptyList()
        val rows = mutableListOf<AppNotification>()
        var at: String? = null
        var id: Long? = null
        do {
            val result = page(at, id)
            rows.addAll(result.data)
            if (!result.hasMore || result.nextBeforeAt == null || result.nextBeforeId == null) break
            if (at == result.nextBeforeAt && id == result.nextBeforeId) break
            at = result.nextBeforeAt
            id = result.nextBeforeId
        } while (true)
        return rows.distinctBy { it.id }
    }

    override suspend fun getUnreadCount(): Int {
        if (client.auth.currentUserOrNull() == null) return 0
        return page(limit = 1).unreadCount
    }

    override suspend fun markAsRead(notificationId: Long) {
        runCatching { client.auth.awaitInitialization() }
        client.postgrest.rpc("mark_my_notifications_read", buildJsonObject { put("p_notification_id", notificationId) })
    }

    override suspend fun markAllAsRead() {
        runCatching { client.auth.awaitInitialization() }
        client.postgrest.rpc("mark_my_notifications_read")
    }

    fun loadIncidentActivityAsync(incidentId: String, onSuccess: Function1<MobileIncidentActivity, Unit>, onError: Function1<Throwable, Unit>) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                runCatching { client.auth.awaitInitialization() }
                val activity = client.postgrest.rpc("get_my_incident_activity", buildJsonObject {
                    put("p_incident_id", incidentId)
                }).decodeAs<MobileIncidentActivity>()
                withContext(Dispatchers.Main) { onSuccess.invoke(activity) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }

    // ---- Java-friendly async helpers ----

    fun loadUnreadNotificationsAsync(
        onSuccess: Function1<List<AppNotification>, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val notifications = getUnreadNotifications()
                withContext(Dispatchers.Main) { onSuccess.invoke(notifications) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }

    fun loadAllNotificationsAsync(
        onSuccess: Function1<List<AppNotification>, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val notifications = getAllNotifications()
                withContext(Dispatchers.Main) { onSuccess.invoke(notifications) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }

    fun loadUnreadCountAsync(
        onSuccess: Function1<Int, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val count = getUnreadCount()
                withContext(Dispatchers.Main) { onSuccess.invoke(count) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }

    fun markAsReadAsync(
        notificationId: Long,
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                markAsRead(notificationId)
                withContext(Dispatchers.Main) { onSuccess.invoke(Unit) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }

    fun markAllAsReadAsync(
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                markAllAsRead()
                withContext(Dispatchers.Main) { onSuccess.invoke(Unit) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }

    suspend fun createBackupRequestNotification(
        incidentKey: String,
        displayCode: String,
        displayType: String,
        location: String,
        coordinates: String,
        requestKey: String,
        requestedAgency: String? = null,
        reason: String? = null
    ) {
        check(loadFieldReportSubmissionPermission(client, incidentKey).backupAllowed()) { "Only the primary incident lead can request backup." }
        val userId = client.auth.currentUserOrNull()?.id
            ?: throw Exception("User not authenticated")


        client.postgrest.rpc(
            "request_incident_assistance",
            kotlinx.serialization.json.buildJsonObject {
                put("p_incident_id", kotlinx.serialization.json.JsonPrimitive(incidentKey))
                put("p_display_code", kotlinx.serialization.json.JsonPrimitive(displayCode))
                put("p_request_key", kotlinx.serialization.json.JsonPrimitive(requestKey))
                put(
                    "p_request_details",
                    kotlinx.serialization.json.buildJsonObject {
                        put("display_type", kotlinx.serialization.json.JsonPrimitive(displayType))
                        put("location", kotlinx.serialization.json.JsonPrimitive(location))
                        put("coordinates", kotlinx.serialization.json.JsonPrimitive(coordinates))
                        requestedAgency?.trim()?.takeIf { it.isNotEmpty() }?.let {
                            put("requested_agency", kotlinx.serialization.json.JsonPrimitive(it))
                        }
                        reason?.trim()?.takeIf { it.isNotEmpty() }?.let {
                            put("reason", kotlinx.serialization.json.JsonPrimitive(it))
                        }
                    }
                )
            }
        )
    }

    @JvmOverloads
    fun createBackupRequestNotificationAsync(
        incidentKey: String,
        displayCode: String,
        displayType: String,
        location: String,
        coordinates: String,
        requestKey: String,
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>,
        requestedAgency: String? = null,
        reason: String? = null
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                createBackupRequestNotification(
                    incidentKey,
                    displayCode,
                    displayType,
                    location,
                    coordinates,
                    requestKey,
                    requestedAgency,
                    reason
                )
                withContext(Dispatchers.Main) { onSuccess.invoke(Unit) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }
}

// ============================================================
// FINAL REPORT DRAFTS REPOSITORY (Server-side drafts)
// ============================================================

interface FinalReportDraftsRepository {
    suspend fun getDraft(incidentId: String): FinalReportDraft?
    suspend fun getAllMyDrafts(): List<FinalReportDraft>
    suspend fun saveDraft(incidentId: String, agencyType: String, draftDetails: Map<String, Any>, status: String = "draft")
    suspend fun deleteDraft(incidentId: String)
    suspend fun promoteDraftToFinal(incidentId: String): Boolean
}

class SupabaseFinalReportDraftsRepository(
    private val client: SupabaseClient
) : FinalReportDraftsRepository {

    override suspend fun getDraft(incidentId: String): FinalReportDraft? {
        val userId = client.auth.currentUserOrNull()?.id ?: return null
        loadFieldReportSubmissionPermission(client, incidentId).requireEditingAllowed()
        val drafts = client.from("responder_report_drafts")
            .select() {
                filter {
                    eq("incident_id", incidentId)
                    eq("author_id", userId)
                }
            }
            .decodeList<FinalReportDraft>()
        return drafts.maxByOrNull { it.updatedAt }
    }

    override suspend fun getAllMyDrafts(): List<FinalReportDraft> {
        val userId = client.auth.currentUserOrNull()?.id ?: return emptyList()
        return client.from("responder_report_drafts")
            .select() {
                filter { eq("author_id", userId) }
            }
            .decodeList<FinalReportDraft>()
            .filter { loadFieldReportSubmissionPermission(client, it.incidentId).editingAllowed() }
    }

    override suspend fun saveDraft(
        incidentId: String,
        agencyType: String,
        draftDetails: Map<String, Any>,
        status: String
    ) {
        loadFieldReportSubmissionPermission(client, incidentId).requireEditingAllowed()
        if (status != "draft") {
            loadFieldReportSubmissionPermission(client, incidentId).requireSubmissionAllowed()
        }
        val detailsJson = kotlinx.serialization.json.JsonObject(draftDetails.mapValues { (key, value) ->
            fun toJson(item: Any?): kotlinx.serialization.json.JsonElement = when (item) {
                null, org.json.JSONObject.NULL -> kotlinx.serialization.json.JsonNull
                is kotlinx.serialization.json.JsonElement -> item
                is String -> kotlinx.serialization.json.JsonPrimitive(item)
                is Number -> kotlinx.serialization.json.JsonPrimitive(item)
                is Boolean -> kotlinx.serialization.json.JsonPrimitive(item)
                is org.json.JSONObject -> {
                    val map = LinkedHashMap<String, kotlinx.serialization.json.JsonElement>()
                    val keys = item.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        map[k] = toJson(item.opt(k))
                    }
                    kotlinx.serialization.json.JsonObject(map)
                }
                is org.json.JSONArray -> kotlinx.serialization.json.JsonArray(
                    (0 until item.length()).map { idx -> toJson(item.opt(idx)) }
                )
                is Map<*, *> -> kotlinx.serialization.json.JsonObject(
                    item.entries.associate { (nestedKey, nested) -> nestedKey.toString() to toJson(nested) }
                )
                is Iterable<*> -> kotlinx.serialization.json.JsonArray(item.map { nested -> toJson(nested) })
                is Array<*> -> kotlinx.serialization.json.JsonArray(item.map { nested -> toJson(nested) })
                else -> kotlinx.serialization.json.JsonPrimitive(item.toString())
            }
            if (key in setOf("media_urls", "suspects_data", "victims_data", "patients", "patients_data") && value is String) {
                runCatching { kotlinx.serialization.json.Json.parseToJsonElement(value) }.getOrElse { toJson(value) }
            } else {
                toJson(value)
            }
        })

        client.postgrest.rpc(
            "save_responder_report_draft",
            kotlinx.serialization.json.buildJsonObject {
                put("p_incident_id", kotlinx.serialization.json.JsonPrimitive(incidentId))
                put("p_agency_type", kotlinx.serialization.json.JsonPrimitive(agencyType.lowercase()))
                put("p_draft_details", detailsJson)
                put("p_status", kotlinx.serialization.json.JsonPrimitive(status))
            }
        )
    }

    override suspend fun deleteDraft(incidentId: String) {
        val userId = client.auth.currentUserOrNull()?.id ?: throw Exception("User not authenticated")
        check(loadFieldReportSubmissionPermission(client, incidentId).isLead) {
            "Only the assigned lead responder can manage field report drafts."
        }
        client.from("responder_report_drafts").delete {
            filter {
                eq("incident_id", incidentId)
                eq("author_id", userId)
            }
        }
    }

    override suspend fun promoteDraftToFinal(incidentId: String): Boolean {
        if (client.auth.currentUserOrNull()?.id == null) return false
        loadFieldReportSubmissionPermission(client, incidentId).requireSubmissionAllowed()
        val draft = getDraft(incidentId) ?: return false
        client.postgrest.rpc(
            "save_responder_report_draft",
            kotlinx.serialization.json.buildJsonObject {
                put("p_incident_id", kotlinx.serialization.json.JsonPrimitive(incidentId))
                put("p_agency_type", kotlinx.serialization.json.JsonPrimitive(draft.agencyType.lowercase()))
                put("p_draft_details", draft.draftDetails)
                put("p_status", kotlinx.serialization.json.JsonPrimitive("ready_for_review"))
            }
        )
        return true
    }

    // ---- Java-friendly async helpers ----

    fun getDraftAsync(
        incidentId: String,
        onSuccess: Function1<FinalReportDraft?, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val draft = getDraft(incidentId)
                withContext(Dispatchers.Main) { onSuccess.invoke(draft) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }

    fun saveDraftAsync(
        incidentId: String,
        agencyType: String,
        draftDetails: Map<String, Any>,
        status: String,
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                saveDraft(incidentId, agencyType, draftDetails, status)
                withContext(Dispatchers.Main) { onSuccess.invoke(Unit) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }

    fun deleteDraftAsync(
        incidentId: String,
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                deleteDraft(incidentId)
                withContext(Dispatchers.Main) { onSuccess.invoke(Unit) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }

    fun promoteDraftToFinalAsync(
        incidentId: String,
        onSuccess: Function1<Boolean, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val result = promoteDraftToFinal(incidentId)
                withContext(Dispatchers.Main) { onSuccess.invoke(result) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }

    fun getAllMyDraftsAsync(
        onSuccess: Function1<List<FinalReportDraft>, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val drafts = getAllMyDrafts()
                withContext(Dispatchers.Main) { onSuccess.invoke(drafts) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }
}

/**
 * Repository for uploading media files to Supabase Storage
 */
class SupabaseStorageRepository(
    private val client: SupabaseClient
) {
    companion object {
        private const val BUCKET_NAME = "incident-media"
    }

    /**
     * Upload a file to Supabase Storage
     * @param fileBytes The file content as byte array
     * @param fileName The name to save the file as (e.g., "incident_123/photo_1.jpg")
     * @param contentType The MIME type (e.g., "image/jpeg", "video/mp4")
     * @return The public URL of the uploaded file
     */
    suspend fun uploadFile(fileBytes: ByteArray, fileName: String, contentType: String): String {
        val userId = client.auth.currentUserOrNull()?.id ?: error("Sign in before uploading report attachments.")
        val (incidentId, boundName) = FieldReportMediaPath.canonical(fileName, userId)
        loadFieldReportSubmissionPermission(client, incidentId).requireUploadAllowed()
        val storage = client.storage
        val bucket = storage.from(BUCKET_NAME)
        
        bucket.upload(boundName, fileBytes) {
            upsert = false
        }
        
        // Return the public URL
        return bucket.publicUrl(boundName)
    }

    /**
     * Upload multiple files and return their URLs
     */
    suspend fun uploadFiles(files: List<Triple<ByteArray, String, String>>): List<String> {
        return files.map { (bytes, name, contentType) ->
            uploadFile(bytes, name, contentType)
        }
    }

    /**
     * Delete a file from storage
     */
    suspend fun deleteFile(fileName: String) {
        val userId = client.auth.currentUserOrNull()?.id ?: error("Sign in before managing report attachments.")
        val (incidentId, boundName) = FieldReportMediaPath.canonical(fileName, userId)
        loadFieldReportSubmissionPermission(client, incidentId).requireUploadAllowed()
        val storage = client.storage
        val bucket = storage.from(BUCKET_NAME)
        bucket.delete(boundName)
    }

    /**
     * Java-friendly helper to upload a single file
     */
    fun uploadFileAsync(
        fileBytes: ByteArray,
        fileName: String,
        contentType: String,
        onSuccess: Function1<String, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val url = uploadFile(fileBytes, fileName, contentType)
                withContext(Dispatchers.Main) { onSuccess.invoke(url) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }

    /**
     * Java-friendly helper to upload multiple files
     */
    fun uploadFilesAsync(
        files: List<Triple<ByteArray, String, String>>,
        onSuccess: Function1<List<String>, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val urls = uploadFiles(files)
                withContext(Dispatchers.Main) { onSuccess.invoke(urls) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }

    /**
     * Java-friendly helper to delete a file
     */
    fun deleteFileAsync(
        fileName: String,
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                deleteFile(fileName)
                withContext(Dispatchers.Main) { onSuccess.invoke(Unit) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }
}

/**
 * Repository for managing push notification tokens in Supabase
 */
class SupabasePushTokenRepository(
    private val client: SupabaseClient
) {
    /**
     * Store or update the FCM push token for a user's device
     */
    suspend fun storePushToken(token: String, userId: String, deviceId: String?) {
        runCatching { client.auth.awaitInitialization() }
        // Prefer SECURITY DEFINER RPC so switching responder accounts on a shared device
        // re-binds the FCM token without hitting push_tokens UPDATE RLS (42501).
        val rpcSucceeded = runCatching {
            client.postgrest.rpc(
                "register_push_token",
                buildJsonObject {
                    put("p_token", token)
                    put("p_device_id", deviceId ?: "")
                    put("p_platform", "android")
                    put("p_app_type", "responder")
                }
            )
        }.isSuccess
        if (rpcSucceeded) return

        val nowIso = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", java.util.Locale.US).apply {
            timeZone = java.util.TimeZone.getTimeZone("UTC")
        }.format(java.util.Date())
        client.from("push_tokens").upsert(
            mapOf(
                "token" to token,
                "user_id" to userId,
                "device_id" to (deviceId ?: ""),
                "platform" to "android",
                "app_type" to "responder",
                "updated_at" to nowIso
            )
        ) {
            onConflict = "user_id,device_id"
        }
    }

    /**
     * Remove push token by device ID (used when disabling notifications)
     */
    suspend fun removeTokenByDeviceId(deviceId: String) {
        val userId = client.auth.currentUserOrNull()?.id ?: error("Authentication required")
        client.from("push_tokens").delete {
            filter { eq("device_id", deviceId); eq("user_id", userId) }
        }
    }

    /**
     * Java-friendly helper to store push token
     */
    fun storePushTokenAsync(
        token: String,
        userId: String,
        deviceId: String?,
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                storePushToken(token, userId, deviceId)
                withContext(Dispatchers.Main) { onSuccess.invoke(Unit) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }

    /**
     * Java-friendly helper to remove push token by device ID
     */
    fun removeTokenByDeviceIdAsync(
        deviceId: String,
        onSuccess: Function1<Unit, Unit>,
        onError: Function1<Throwable, Unit>
    ) {
        CoroutineScope(Dispatchers.IO).launch {
            try {
                removeTokenByDeviceId(deviceId)
                withContext(Dispatchers.Main) { onSuccess.invoke(Unit) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) { onError.invoke(t) }
            }
        }
    }
}
