package com.example.iresponderapp;

import android.content.res.ColorStateList;
import android.graphics.Color;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import com.example.iresponderapp.supabase.SupabaseAuthRepository;
import com.example.iresponderapp.supabase.SupabaseFinalReportDraftsRepository;
import com.example.iresponderapp.supabase.SupabaseIncidentsRepository;
import com.example.iresponderapp.supabase.SupabaseUnitReportsRepository;
import com.google.android.material.button.MaterialButton;
import org.json.JSONObject;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import kotlin.Unit;

/** Shared accomplishment form for registered agencies without a specialized form. */
public class GeneralReportFormActivity extends AppCompatActivity {
    private String incidentId, agency, userId;
    private EditText narrative, actions, outcome;
    private TextView status;
    private MaterialButton save, submit;
    private boolean busy = true, readOnly, destroyed, submitted;
    private JSONObject retainedDetails = new JSONObject();
    private SupabaseIncidentsRepository incidents;
    private SupabaseUnitReportsRepository reports;
    private SupabaseFinalReportDraftsRepository drafts;
    private com.example.iresponderapp.util.ReportDraftManager draftManager;
    private com.example.iresponderapp.util.FieldReportSubmissionGate fieldReportGate;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        com.example.iresponderapp.util.FieldReportSubmissionGate.authorizeFormEntry(this, () -> initializeForm(saved));
    }

    private MaterialButton styledButton(String label, int bgColor, int textColor) {
        MaterialButton btn = new MaterialButton(this);
        btn.setText(label);
        btn.setAllCaps(false);
        btn.setCornerRadius(dp(12));
        btn.setMinHeight(dp(48));
        btn.setTextColor(textColor);
        btn.setBackgroundTintList(new ColorStateList(
                new int[][]{new int[]{-android.R.attr.state_enabled}, new int[]{}},
                new int[]{Color.rgb(203, 213, 225), bgColor}
        ));
        return btn;
    }

    private void initializeForm(Bundle saved) {
        IreportApp app = (IreportApp) getApplication();
        incidents = (SupabaseIncidentsRepository) app.getIncidentsRepository();
        reports = (SupabaseUnitReportsRepository) app.getUnitReportsRepository();
        drafts = app.getFinalReportDraftsRepository();
        draftManager = new com.example.iresponderapp.util.ReportDraftManager(this);
        userId = ((SupabaseAuthRepository) app.getAuthRepository()).getCurrentUserId();
        incidentId = getIntent().getStringExtra("INCIDENT_KEY");
        agency = getIntent().getStringExtra("INCIDENT_AGENCY");
        if (incidentId == null || userId == null) { finish(); return; }

        ScrollView scroll = new ScrollView(this);
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        int padding = dp(20);
        form.setPadding(padding, padding, padding, padding);
        scroll.setFillViewport(true);
        scroll.addView(form);
        setContentView(scroll);
        com.example.iresponderapp.util.KeyboardInsets.install(this);

        MaterialButton back = styledButton("‹ Back to reports", Color.TRANSPARENT, Color.rgb(74, 95, 92));
        back.setElevation(0f);
        back.setOnClickListener(v -> finish());
        form.addView(back, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        TextView title = new TextView(this);
        title.setText("General accomplishment report");
        title.setTextSize(22);
        title.setPadding(0, dp(12), 0, dp(6));
        form.addView(title);
        status = new TextView(this);
        status.setText("Loading your report and assignment…");
        form.addView(status);
        narrative = field(form, "Incident narrative *", "Describe what you observed.", 101);
        actions = field(form, "Actions taken *", "Describe your team's response.", 102);
        outcome = field(form, "Outcome and handover *", "Describe the result and any follow-up needed.", 103);
        if (saved != null) populate(saved.getString("general_details", "{}"));

        LinearLayout actionRow = new LinearLayout(this);
        actionRow.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams rowParams = new LinearLayout.LayoutParams(-1, -2);
        rowParams.topMargin = dp(20);
        save = styledButton("Save Draft", Color.rgb(71, 85, 105), Color.WHITE);
        submit = styledButton("Submit Report", Color.rgb(40, 167, 69), Color.WHITE);
        LinearLayout.LayoutParams saveLp = new LinearLayout.LayoutParams(0, -2, 1f);
        saveLp.setMarginEnd(dp(8));
        LinearLayout.LayoutParams submitLp = new LinearLayout.LayoutParams(0, -2, 1f);
        submitLp.setMarginStart(dp(8));
        actionRow.addView(save, saveLp);
        actionRow.addView(submit, submitLp);
        form.addView(actionRow, rowParams);

        fieldReportGate = new com.example.iresponderapp.util.FieldReportSubmissionGate(this, reports, incidentId, submit);
        save.setOnClickListener(v -> save(false));
        submit.setOnClickListener(v -> {
            if (narrative.getText().toString().trim().length() < 20) {
                narrative.setError("Add a narrative of at least 20 characters.");
                narrative.requestFocus();
                return;
            }
            if (actions.getText().toString().trim().isEmpty()) {
                actions.setError("Describe the actions taken.");
                actions.requestFocus();
                return;
            }
            if (outcome.getText().toString().trim().isEmpty()) {
                outcome.setError("Record the outcome or follow-up.");
                outcome.requestFocus();
                return;
            }
            new AlertDialog.Builder(this).setTitle("Submit report?")
                .setMessage("The lead officer's submitted field report will become read-only for desk review.")
                .setNegativeButton("Cancel", null).setPositiveButton("Submit", (dialog, which) -> save(true)).show();
        });
        updateButtons();
        reports.loadReportByIncidentIdAsync(incidentId, report -> {
            if (!active()) return Unit.INSTANCE;
            if (report != null) {
                agency = report.getAgency() != null ? report.getAgency() : "GENERAL";
                readOnly = true;
                populate(report.getDetails() != null ? report.getDetails().toString() : "{}");
                busy = false;
                status.setText(agency.toUpperCase(Locale.US) + " · Submitted report (read-only)");
                updateButtons();
            } else {
                drafts.getDraftAsync(incidentId, draft -> {
                    if (!active()) return Unit.INSTANCE;
                    if (draft != null && saved == null && draft.getDraftDetails() != null) {
                        populate(draft.getDraftDetails().toString());
                    } else if (saved == null && draftManager != null) {
                        com.example.iresponderapp.util.ReportDraftManager.ReportDraft local = draftManager.loadDraft(incidentId, "general");
                        if (local != null && local.narrative != null && local.narrative.trim().startsWith("{")) {
                            populate(local.narrative);
                        }
                    }
                    validateAssignment(() -> { busy = false; updateButtons(); fieldReportGate.refresh(); }, this::loadFailed);
                    return Unit.INSTANCE;
                }, this::loadFailed);
            }
            return Unit.INSTANCE;
        }, this::loadFailed);
    }

    private EditText field(LinearLayout form, String label, String hint, int id) {
        TextView heading = new TextView(this);
        heading.setText(label); heading.setTextSize(15);
        heading.setPadding(0, dp(16), 0, dp(6)); form.addView(heading);
        EditText input = new EditText(this);
        input.setId(id); input.setHint(hint); input.setMinLines(3);
        input.setGravity(Gravity.TOP | Gravity.START);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        form.addView(input, new LinearLayout.LayoutParams(-1, -2));
        return input;
    }

    private void populate(String json) {
        try {
            retainedDetails = new JSONObject(json != null && !json.trim().isEmpty() ? json : "{}");
            narrative.setText(retainedDetails.optString("narrative", retainedDetails.optString("summary", "")));
            actions.setText(retainedDetails.optString("actionsTaken", retainedDetails.optString("actions_taken", "")));
            outcome.setText(retainedDetails.optString("outcome", ""));
        } catch (Exception error) { loadFailed(error); }
    }

    private void validateAssignment(Runnable ready, kotlin.jvm.functions.Function1<Throwable, Unit> onError) {
        incidents.loadIncidentByIdAsync(incidentId, incident -> {
            if (!active()) return Unit.INSTANCE;
            if (incident == null) { onError.invoke(new Exception("Incident could not be loaded.")); return Unit.INSTANCE; }
            incidents.loadMyStationAssignmentAsync(incidentId, assignment -> {
                if (!active()) return Unit.INSTANCE;
                if (assignment == null || !assignment.canDocument(incident.getStatus(), userId)
                    || java.util.Arrays.asList("closed", "cancelled", "rejected").contains(incident.getStatus())) {
                    onError.invoke(new Exception("You must be assigned and marked as arrived before completing this report."));
                } else {
                    agency = assignment.getAgencyType();
                    if (agency == null || agency.isEmpty()) onError.invoke(new Exception("Your station agency could not be loaded."));
                    else { status.setText(agency.toUpperCase(Locale.US) + " · Your station's accomplishment report"); ready.run(); }
                }
                return Unit.INSTANCE;
            }, onError);
            return Unit.INSTANCE;
        }, onError);
    }

    private Map<String, Object> buildDetailsMap() {
        Map<String, Object> details = new HashMap<>();
        java.util.Iterator<String> keys = retainedDetails.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            Object val = retainedDetails.opt(key);
            if (val != null && val != JSONObject.NULL) details.put(key, val);
        }
        details.remove("summary");
        details.remove("actions_taken");
        details.put("report_type", "GENERAL");
        details.put("timestamp", new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(new Date()));
        details.put("narrative", narrative.getText().toString().trim());
        details.put("actionsTaken", actions.getText().toString().trim());
        details.put("actions_taken", actions.getText().toString().trim());
        details.put("outcome", outcome.getText().toString().trim());
        return details;
    }

    private void save(boolean publish) {
        if (busy || readOnly) return;
        if (publish) {
            String error = com.example.iresponderapp.util.ReportInputRules.narrativeError(narrative.getText().toString());
            if (error != null) { narrative.setError(error); narrative.requestFocus(); return; }
            busy = true; updateButtons();
            fieldReportGate.run(() -> performSave(true), () -> { busy = false; updateButtons(); });
        } else {
            performSave(false);
        }
    }

    private void saveLocalDraft() {
        com.example.iresponderapp.util.FieldReportSubmissionGate.saveLocalDraftIfAuthorized(this, incidentId, () -> {
            if (draftManager == null) return;
            com.example.iresponderapp.util.ReportDraftManager.ReportDraft draft = new com.example.iresponderapp.util.ReportDraftManager.ReportDraft();
            draft.narrative = new JSONObject(buildDetailsMap()).toString();
            draftManager.saveDraft(incidentId, "general", draft);
        });
    }

    private void performSave(boolean publish) {
        busy = true; updateButtons();
        validateAssignment(() -> {
            Map<String, Object> details = buildDetailsMap();
            if (!publish) {
                drafts.saveDraftAsync(incidentId, agency, details, "draft", unit -> {
                    saveLocalDraft();
                    if (active()) { busy = false; updateButtons(); Toast.makeText(this, "Draft saved", Toast.LENGTH_SHORT).show(); }
                    return Unit.INSTANCE;
                }, error -> {
                    saveLocalDraft();
                    return saveFailed(error);
                });
            } else {
                reports.createOrUpdateReportAsync(incidentId, agency.toUpperCase(Locale.US), agency.toUpperCase(Locale.US) + " accomplishment report", details, unit -> {
                    submitted = true;
                    if (draftManager != null) draftManager.deleteDraft(incidentId, "general");
                    drafts.deleteDraftAsync(incidentId, u -> Unit.INSTANCE, e -> Unit.INSTANCE);
                    if (active()) { Toast.makeText(this, "Report submitted", Toast.LENGTH_SHORT).show(); finish(); }
                    return Unit.INSTANCE;
                }, this::saveFailed);
            }
        }, this::saveFailed);
    }

    @Override protected void onPause() {
        super.onPause();
        if (!busy && !readOnly && !submitted && incidentId != null && agency != null && !agency.isEmpty()) {
            saveLocalDraft();
            drafts.saveDraftAsync(incidentId, agency, buildDetailsMap(), "draft", u -> Unit.INSTANCE, e -> Unit.INSTANCE);
        }
    }

    private Unit loadFailed(Throwable error) {
        if (active()) { busy = false; readOnly = true; status.setText(error.getMessage() == null ? "Unable to load this report. Reopen to retry." : error.getMessage()); updateButtons(); }
        return Unit.INSTANCE;
    }
    private Unit saveFailed(Throwable error) {
        if (active()) {
            busy = false; updateButtons();
            if (!readOnly && fieldReportGate != null) fieldReportGate.refresh();
            Toast.makeText(this, error.getMessage() == null ? "Report could not be saved. Retry." : error.getMessage(), Toast.LENGTH_LONG).show();
        }
        return Unit.INSTANCE;
    }
    private void updateButtons() {
        save.setEnabled(!busy && !readOnly);
        submit.setEnabled(!busy && !readOnly && fieldReportGate != null && fieldReportGate.wasAllowed());
        narrative.setEnabled(!busy && !readOnly); actions.setEnabled(!busy && !readOnly); outcome.setEnabled(!busy && !readOnly);
    }
    private boolean active() { return !destroyed && !isFinishing(); }
    @Override protected void onResume() {
        super.onResume();
        if (readOnly && fieldReportGate != null) {
            com.example.iresponderapp.util.FieldReportSubmissionGate.authorizeFormEntry(this, () -> {});
        }
        if (!busy && !readOnly && fieldReportGate != null) fieldReportGate.refresh();
    }
    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    @Override protected void onSaveInstanceState(Bundle state) {
        try {
            JSONObject details = new JSONObject(retainedDetails.toString());
            details.put("narrative", narrative.getText().toString());
            details.put("actionsTaken", actions.getText().toString());
            details.put("outcome", outcome.getText().toString());
            state.putString("general_details", details.toString());
        } catch (Exception ignored) { /* Native input state is also retained by view IDs. */ }
        super.onSaveInstanceState(state);
    }
    @Override protected void onDestroy() { destroyed = true; super.onDestroy(); }
}
