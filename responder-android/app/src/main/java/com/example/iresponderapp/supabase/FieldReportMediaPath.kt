package com.example.iresponderapp.supabase

/** Bind every native report attachment to its incident and authenticated lead. */
object FieldReportMediaPath {
    private val uuid = Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")

    fun canonical(fileName: String, userId: String): Pair<String, String> {
        require(uuid.matches(userId)) { "Sign in before uploading report attachments." }
        val parts = fileName.removePrefix("drafts/").split('/')
        val incidentId: String
        val leaf: String
        when {
            parts.size == 4 && parts[0] == "field-reports" -> {
                incidentId = parts[1]
                require(parts[2] == userId) { "Report attachment author must match your signed-in account." }
                leaf = parts[3]
            }
            parts.size == 3 && parts[0] in setOf("pnp", "bfp", "mdrrmo", "mdrrmo_disaster") -> {
                incidentId = parts[1]
                leaf = parts[2]
            }
            else -> throw IllegalArgumentException("Use an incident field report attachment path.")
        }
        require(uuid.matches(incidentId) && leaf.isNotBlank() && leaf !in setOf(".", "..")
            && !leaf.contains('\\') && !leaf.contains('%') && !leaf.contains('?') && !leaf.contains('#')) {
            "Report attachment path is invalid."
        }
        return incidentId to "field-reports/$incidentId/$userId/$leaf"
    }
}
