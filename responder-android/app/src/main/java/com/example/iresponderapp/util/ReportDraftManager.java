package com.example.iresponderapp.util;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.util.Log;

import com.example.iresponderapp.IreportApp;
import com.google.gson.Gson;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Manages draft storage for report forms using SharedPreferences.
 * Allows saving and restoring form data when the app is closed or navigated away.
 */
public class ReportDraftManager {

    private static final String TAG = "ReportDraftManager";
    private static final String PREFS_NAME = "report_drafts";
    private static final String KEY_PREFIX = "draft_";

    private final SharedPreferences prefs;
    private final Gson gson;
    private final Context appContext;

    public ReportDraftManager(Context context) {
        this.appContext = context.getApplicationContext();
        this.prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        this.gson = new Gson();
    }

    private String currentAuthorScope() {
        String userId = null;
        if (appContext instanceof IreportApp) {
            userId = ((IreportApp) appContext).getAuthRepository().getCurrentUserId();
        }
        return userId == null || userId.trim().isEmpty() ? "unbound" : userId;
    }

    private String normalizedAgency(String agencyType) {
        return agencyType == null ? "unknown" : agencyType.trim().toLowerCase(Locale.US);
    }

    private String draftKey(String incidentKey, String agencyType) {
        return KEY_PREFIX + normalizedAgency(agencyType) + "_" + incidentKey + "_" + currentAuthorScope();
    }

    /**
     * Save a draft for a specific incident
     */
    public void saveDraft(String incidentKey, String agencyType, ReportDraft draft) {
        if (incidentKey == null || draft == null) return;
        String key = draftKey(incidentKey, agencyType);
        String json = gson.toJson(draft);
        prefs.edit().putString(key, json).apply();
    }

    /**
     * Load a draft for a specific incident
     */
    public ReportDraft loadDraft(String incidentKey, String agencyType) {
        if (incidentKey == null) return null;
        String key = draftKey(incidentKey, agencyType);
        String json = prefs.getString(key, null);
        if (json == null) {
            return null;
        }
        try {
            return gson.fromJson(json, ReportDraft.class);
        } catch (Exception e) {
            Log.w(TAG, "Corrupted local draft cleared for key=" + key + ": " + e.getMessage());
            prefs.edit().remove(key).apply();
            return null;
        }
    }

    /**
     * Delete a draft after successful submission
     */
    public void deleteDraft(String incidentKey, String agencyType) {
        if (incidentKey == null) return;
        prefs.edit()
            .remove(draftKey(incidentKey, agencyType))
            .apply();
    }

    /**
     * Check if a draft exists
     */
    public boolean hasDraft(String incidentKey, String agencyType) {
        if (incidentKey == null) return false;
        return prefs.contains(draftKey(incidentKey, agencyType));
    }

    /**
     * Data class to hold draft information
     */
    public static class ReportDraft {
        public String narrative;
        public List<PersonData> suspects;
        public List<PersonData> victims;
        public List<String> mediaUriStrings;
        public Map<String, String> additionalFields;
        public long lastModified;

        public ReportDraft() {
            suspects = new ArrayList<>();
            victims = new ArrayList<>();
            mediaUriStrings = new ArrayList<>();
            additionalFields = new HashMap<>();
            lastModified = System.currentTimeMillis();
        }

        public List<Uri> getMediaUris() {
            List<Uri> uris = new ArrayList<>();
            if (mediaUriStrings != null) {
                for (String uriString : mediaUriStrings) {
                    if (uriString == null || uriString.trim().isEmpty()) continue;
                    try {
                        uris.add(Uri.parse(uriString));
                    } catch (Exception ignored) {}
                }
            }
            return uris;
        }

        public void setMediaUris(List<Uri> uris) {
            mediaUriStrings = new ArrayList<>();
            if (uris != null) {
                for (Uri uri : uris) {
                    if (uri != null) {
                        mediaUriStrings.add(uri.toString());
                    }
                }
            }
        }
    }

    /**
     * Data class for person entries (suspects/victims)
     */
    public static class PersonData {
        public String firstName;
        public String middleName;
        public String lastName;
        public String address;
        public String occupation;
        public String status;

        public PersonData() {}

        public PersonData(String firstName, String middleName, String lastName,
                          String address, String occupation, String status) {
            this.firstName = firstName;
            this.middleName = middleName;
            this.lastName = lastName;
            this.address = address;
            this.occupation = occupation;
            this.status = status;
        }
    }
}
