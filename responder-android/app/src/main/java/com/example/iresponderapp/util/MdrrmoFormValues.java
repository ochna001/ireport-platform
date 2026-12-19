package com.example.iresponderapp.util;

import java.util.Locale;

/** Report values stay meaningful across prompts, saved drafts and older builds. */
public final class MdrrmoFormValues {
    private MdrrmoFormValues() {}

    public static boolean isDisasterReport(String reportType, boolean legacyDisasterFields) {
        String type = reportType == null ? "" : reportType.trim();
        return "DISASTER".equalsIgnoreCase(type) || (type.isEmpty() && legacyDisasterFields);
    }

    public static String selectedValue(Object selected) {
        String value = selected == null ? "" : selected.toString().trim();
        return value.toLowerCase(Locale.US).startsWith("select") ? "" : value;
    }

    public static String countText(Object value) {
        String text = value == null ? "" : value.toString().trim();
        return "null".equalsIgnoreCase(text) ? "" : text;
    }

    public static boolean validOptionalCount(String value) {
        return ReportInputRules.validCount(countText(value));
    }

    public static boolean validOptionalTime(String value) {
        String text = value == null ? "" : value.trim();
        // Retain times entered by older builds as well as the current 24-hour picker.
        return ReportInputRules.unknown(text) || text.matches("(?:[01]?\\d|2[0-3]):[0-5]\\d")
                || text.toUpperCase(Locale.US).matches("(?:0?[1-9]|1[0-2]):[0-5]\\d\\s*[AP]M");
    }
    public static Integer recordedTimeMinutes(String value) {
        String text=value==null?"":value.trim();
        java.util.regex.Matcher match=java.util.regex.Pattern.compile("^(\\d{1,2}):([0-5]\\d)(?:\\s*([AP]M))?$",java.util.regex.Pattern.CASE_INSENSITIVE).matcher(text);
        if(!match.matches())return null;
        int hour=Integer.parseInt(match.group(1)),minute=Integer.parseInt(match.group(2));String period=match.group(3);
        if(period==null)return hour<=23?hour*60+minute:null;
        if(hour<1||hour>12)return null;
        return (hour%12+(period.equalsIgnoreCase("PM")?12:0))*60+minute;
    }
}
