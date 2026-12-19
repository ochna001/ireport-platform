package com.example.iresponderapp.supabase

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AssignedIncidentProjectionTest {

    @Test
    fun supportingAssignmentProjectionPreservesItsAgencyAndIndividualCompletion() {
        val assignment = Json.decodeFromString<ParticipatingStationAssignment>("""
            {"id":12,"incident_id":"pnp-led-incident","station_id":20,"agency_id":5,
             "role":"supporting","status":"in_progress","assigned_officer_ids":["bfp-1","bfp-2"],
             "completed_officer_ids":["bfp-1"],"assigned_resource_ids":[8]}
        """.trimIndent())
        assertEquals(5, assignment.agencyId)
        assertEquals(listOf("bfp-1", "bfp-2"), assignment.assignedOfficerIds)
        assertEquals(listOf("bfp-1"), assignment.completedOfficerIds)
        assertEquals("supporting", assignment.role)
    }

    @Test
    fun narrowAssignedIncidentQueryRowsDecodeFromSupabaseJson() {
        val profile = Json.decodeFromString<ProfileAgencyIdRow>("""{"agency_id":7}""")
        val unassignedProfile = Json.decodeFromString<ProfileAgencyIdRow>("""{"agency_id":null}""")
        val agency = Json.decodeFromString<AgencyShortNameRow>("""{"short_name":"PNP"}""")
        val incident = Json.decodeFromString<IncidentIdRow>("""{"id":"incident-123"}""")

        assertEquals(7, profile.agencyId)
        assertNull(unassignedProfile.agencyId)
        assertEquals("PNP", agency.shortName)
        assertEquals("incident-123", incident.id)
    }
}
