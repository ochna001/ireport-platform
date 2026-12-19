package com.example.iresponderapp.util;

import android.content.Context;
import android.content.SharedPreferences;

public class PreferencesManager {
    
    private static final String PREFS_NAME = "IreportPreferences";
    private static final String KEY_PUSH_NOTIFICATIONS_ENABLED = "push_notifications_enabled";
    private static final String KEY_LAST_TOKEN = "last_push_token";
    private static final String KEY_DEVICE_ID = "device_id";
    
    private final SharedPreferences preferences;
    
    public PreferencesManager(Context context) {
        this.preferences = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }
    
    public boolean isPushNotificationsEnabled() {
        return preferences.getBoolean(KEY_PUSH_NOTIFICATIONS_ENABLED, true);
    }
    
    public void setPushNotificationsEnabled(boolean enabled) {
        preferences.edit()
                .putBoolean(KEY_PUSH_NOTIFICATIONS_ENABLED, enabled)
                .apply();
    }
    
    public String getLastPushToken() {
        return preferences.getString(KEY_LAST_TOKEN, null);
    }
    
    public void setLastPushToken(String token) {
        preferences.edit()
                .putString(KEY_LAST_TOKEN, token)
                .apply();
    }
    
    public String getDeviceId() {
        String deviceId = preferences.getString(KEY_DEVICE_ID, null);
        if (deviceId == null) {
            deviceId = java.util.UUID.randomUUID().toString();
            preferences.edit()
                    .putString(KEY_DEVICE_ID, deviceId)
                    .apply();
        }
        return deviceId;
    }
}
