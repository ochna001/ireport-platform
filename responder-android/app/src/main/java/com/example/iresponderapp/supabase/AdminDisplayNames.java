package com.example.iresponderapp.supabase;

/** Display compatibility for legacy messages; stored values remain unchanged. */
public final class AdminDisplayNames {
    private AdminDisplayNames() { }
    public static String format(String value) {
        return value == null ? "" : value.replaceAll("(?i)\\b(?:Main Dispatcher|System Admin)\\b", "Admin");
    }
}
