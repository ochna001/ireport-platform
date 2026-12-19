package com.example.iresponderapp;

import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;

import androidx.appcompat.app.AppCompatActivity;

import kotlin.Unit;

/**
 * Splash screen that awaits Supabase Auth initialization and forwards
 * any notification deep-link extras to ResponderDashboard.
 */
public class SplashActivity extends AppCompatActivity {

    private static final long MIN_SPLASH_MS = 600L;
    private long createdAtMs;
    private boolean navigated;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_splash);
        createdAtMs = System.currentTimeMillis();

        IreportApp app = (IreportApp) getApplication();
        app.ensureAuthReadyAsync(userId -> {
            if (isFinishing() || isDestroyed() || navigated) return Unit.INSTANCE;
            long elapsed = System.currentTimeMillis() - createdAtMs;
            long delay = Math.max(0L, MIN_SPLASH_MS - elapsed);
            new Handler(Looper.getMainLooper()).postDelayed(() -> navigate(userId), delay);
            return Unit.INSTANCE;
        });
    }

    private void navigate(String userId) {
        if (isFinishing() || isDestroyed() || navigated) return;
        navigated = true;

        IreportApp app = (IreportApp) getApplication();
        Intent intent;
        if (userId != null && !userId.isEmpty()) {
            try {
                app.startRealtimeNotifications();
            } catch (Exception e) {
                android.util.Log.w("Splash", "Failed to start realtime notifications", e);
            }
            intent = new Intent(this, ResponderDashboard.class);
            Intent source = getIntent();
            if (source != null) {
                String incidentId = source.getStringExtra("incident_id");
                if (incidentId == null || incidentId.isEmpty()) {
                    incidentId = source.getStringExtra("INCIDENT_KEY");
                }
                if (incidentId != null && !incidentId.isEmpty()) {
                    intent.putExtra("incident_id", incidentId);
                }
                String notificationId = source.getStringExtra("notification_id");
                if (notificationId != null && !notificationId.isEmpty()) {
                    intent.putExtra("notification_id", notificationId);
                }
                String chatScope = source.getStringExtra("chat_scope");
                if (chatScope != null && !chatScope.isEmpty()) {
                    intent.putExtra("chat_scope", chatScope);
                }
                String title = source.getStringExtra("title");
                if (title != null && !title.isEmpty()) {
                    intent.putExtra("title", title);
                }
            }
        } else {
            intent = new Intent(this, responderSignIn.class);
        }

        startActivity(intent);
        finish();
    }
}
