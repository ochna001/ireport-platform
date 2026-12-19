package com.example.iresponderapp.supabase;

import java.util.Locale;

/** Keeps responder labels readable while preserving the database status code. */
public final class IncidentStatusFormatter {
    private IncidentStatusFormatter() { }

    public static String label(String status) {
        String value = status == null ? "" : status.trim().toLowerCase(Locale.ROOT);
        switch (value) {
            case "ai_routing":
                return "RECEIVED";
            case "in_progress":
            case "responding":
                return "IN PROGRESS";
            case "pending":
                return "PENDING";
            case "assigned":
                return "TEAM ASSIGNED";
            case "resolved":
                return "RESOLVED";
            case "closed":
                return "CLOSED";
            case "rejected":
                return "REJECTED";
            case "cancelled":
                return "CANCELLED";
            default:
                return "NEEDS REVIEW";
        }
    }
}
