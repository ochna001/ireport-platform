package com.example.iresponderapp.supabase

import org.junit.Assert.*
import org.junit.Test

class FieldReportMediaPathTest {
    private val incident = "b2b86077-3176-4306-a7ef-b36590ea8811"
    private val user = "8c81f106-bdb1-43d4-b3c8-28e6fd878049"

    @Test
    fun legacyAgencyAndDraftMediaAreStoredUnderIncidentAndCurrentAuthor() {
        for (prefix in listOf("pnp", "bfp", "mdrrmo", "mdrrmo_disaster")) {
            for (draft in listOf("", "drafts/")) {
                val (id, path) = FieldReportMediaPath.canonical("$draft$prefix/$incident/evidence.jpg", user)
                assertEquals(incident, id)
                assertEquals("field-reports/$incident/$user/evidence.jpg", path)
            }
        }
    }

    @Test
    fun canonicalMediaCannotBeReboundToAnotherAuthor() {
        val path = "field-reports/$incident/$user/evidence.mp4"
        assertEquals(incident to path, FieldReportMediaPath.canonical(path, user))
        assertThrows(IllegalArgumentException::class.java) {
            FieldReportMediaPath.canonical(path, "1f877705-1fd9-4c84-874c-52b214c1243b")
        }
    }

    @Test
    fun invalidOrUnscopedPathsCannotReachStorageUpload() {
        for (path in listOf("evidence.jpg", "avatars/$incident/photo.jpg", "pnp/not-an-incident/photo.jpg",
            "pnp/$incident/../photo.jpg", "pnp/$incident/..", "pnp/$incident/a%2fb.jpg",
            "pnp/$incident/photo.jpg?x=1", "pnp/$incident/a\\b.jpg")) {
            assertThrows(path, IllegalArgumentException::class.java) { FieldReportMediaPath.canonical(path, user) }
        }
        assertThrows(IllegalArgumentException::class.java) {
            FieldReportMediaPath.canonical("pnp/$incident/photo.jpg", "unsigned-user")
        }
    }
}
