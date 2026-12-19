package com.example.iresponderapp.supabase;

import androidx.annotation.Nullable;

/** Formats the server-assigned public incident reference without replacing the UUID key. */
public final class IncidentReferenceFormatter {
    private IncidentReferenceFormatter() {}

    public static String format(@Nullable String incidentReference, @Nullable String incidentId) {
        if (incidentReference != null && !incidentReference.trim().isEmpty()) {
            return incidentReference.trim().toUpperCase(java.util.Locale.ROOT);
        }
        if (incidentId == null || incidentId.isEmpty()) return "N/A";
        return incidentId.substring(0, Math.min(8, incidentId.length())).toUpperCase(java.util.Locale.ROOT);
    }
}
