package com.example.iresponderapp.util;

import android.app.Activity;
import android.widget.Button;
import android.widget.Toast;
import com.example.iresponderapp.IreportApp;
import com.example.iresponderapp.supabase.SupabaseUnitReportsRepository;
import java.util.concurrent.ConcurrentHashMap;
import kotlin.Unit;

/** Shared form control; every submission rechecks the auth-scoped server decision. */
public final class FieldReportSubmissionGate {
    private static final ConcurrentHashMap<String, Boolean> sessionVerifiedEditing = new ConcurrentHashMap<>();

    public static void clearSessionCache() {
        sessionVerifiedEditing.clear();
    }

    private final Activity activity;
    private final SupabaseUnitReportsRepository reports;
    private final String incidentId;
    private final Button submit;
    private boolean lastCheckAllowed;

    public FieldReportSubmissionGate(Activity activity, SupabaseUnitReportsRepository reports,
                                     String incidentId, Button submit) {
        this.activity = activity;
        this.reports = reports;
        this.incidentId = incidentId;
        this.submit = submit;
        if (!activity.getIntent().getBooleanExtra("IS_EDIT_MODE", false)) refresh();
    }

    /** Check before creating editable views, including direct activity intents. */
    public static void authorizeFormEntry(Activity activity, Runnable allowed) {
        String incidentId = activity.getIntent().getStringExtra("INCIDENT_KEY");
        if (incidentId == null) { activity.finish(); return; }
        SupabaseUnitReportsRepository reports = (SupabaseUnitReportsRepository)
            ((IreportApp) activity.getApplication()).getUnitReportsRepository();
        reports.loadFieldReportSubmissionPermissionAsync(incidentId, permission -> {
            if (activity.isFinishing() || activity.isDestroyed()) return Unit.INSTANCE;
            boolean readOnly = activity.getIntent().getBooleanExtra("IS_EDIT_MODE", false);
            sessionVerifiedEditing.put(incidentId, permission.editingAllowed());
            if ((readOnly ? permission.viewAllowed() : permission.editingAllowed())) {
                allowed.run();
            } else {
                Toast.makeText(activity, "Only the assigned lead responder can open the field report. You can view incident updates and use team chat.", Toast.LENGTH_LONG).show();
                activity.finish();
            }
            return Unit.INSTANCE;
        }, error -> {
            if (!activity.isFinishing() && !activity.isDestroyed()) {
                Toast.makeText(activity, "Connect to verify report access, then reopen this incident.", Toast.LENGTH_LONG).show();
                activity.finish();
            }
            return Unit.INSTANCE;
        });
    }

    /**
     * Save a local offline fallback draft when the responder was authorized to edit in this session.
     * Re-checks the server when online, and falls back to the in-session verified permission if offline.
     */
    public static void saveLocalDraftIfAuthorized(Activity activity, String incidentId, Runnable save) {
        if (incidentId == null || activity.isDestroyed()) return;
        SupabaseUnitReportsRepository reports = (SupabaseUnitReportsRepository)
            ((IreportApp) activity.getApplication()).getUnitReportsRepository();
        reports.loadFieldReportSubmissionPermissionAsync(incidentId, permission -> {
            sessionVerifiedEditing.put(incidentId, permission.editingAllowed());
            if (permission.editingAllowed()) save.run();
            return Unit.INSTANCE;
        }, error -> {
            if (Boolean.TRUE.equals(sessionVerifiedEditing.get(incidentId))) {
                save.run();
            }
            return Unit.INSTANCE;
        });
    }

    /** Presentation state only. This never authorizes a later submission. */
    public boolean wasAllowed() { return lastCheckAllowed; }

    public void refresh() { check(null, null, false); }

    public void run(Runnable allowed, Runnable blocked) { check(allowed, blocked, true); }

    private boolean active() { return !activity.isFinishing() && !activity.isDestroyed(); }

    private void check(Runnable allowed, Runnable blocked, boolean notify) {
        lastCheckAllowed = false;
        submit.setEnabled(false);
        submit.setText("Checking...");
        reports.loadFieldReportSubmissionPermissionAsync(incidentId, permission -> {
            if (!active()) return Unit.INSTANCE;
            sessionVerifiedEditing.put(incidentId, permission.editingAllowed());
            if (!permission.editingAllowed()) {
                Toast.makeText(activity, "Only the assigned lead responder can edit the field report. Return to incident details to view updates.", Toast.LENGTH_LONG).show();
                if (blocked != null) blocked.run();
                activity.finish();
                return Unit.INSTANCE;
            }
            lastCheckAllowed = permission.submissionAllowed();
            String reason = permission.getReason();
            if (reason == null || reason.trim().isEmpty()) {
                reason = "Only the currently assigned lead officer can submit the Field Officer Report.";
            }
            submit.setEnabled(lastCheckAllowed);
            submit.setText(lastCheckAllowed ? "Submit Report" : "Submit Locked");
            submit.setContentDescription(lastCheckAllowed ? "Submit Field Officer Report" : reason);
            if (lastCheckAllowed) {
                if (allowed != null) allowed.run();
            } else {
                if (notify) Toast.makeText(activity, reason, Toast.LENGTH_LONG).show();
                if (blocked != null) blocked.run();
            }
            return Unit.INSTANCE;
        }, error -> {
            if (!active()) return Unit.INSTANCE;
            lastCheckAllowed = false;
            submit.setEnabled(false);
            submit.setText("Offline");
            submit.setContentDescription("Connect to verify your current assignment before editing or submitting the field report.");
            if (notify) {
                Toast.makeText(activity,
                    "Connect to verify your current assignment, then try submitting again.", Toast.LENGTH_LONG).show();
            }
            if (blocked != null) blocked.run();
            return Unit.INSTANCE;
        });
    }
}
