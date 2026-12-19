package com.example.iresponderapp;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.FileProvider;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Log;
import android.view.View;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.Spinner;
import android.widget.TextView;
import android.widget.Toast;

import com.example.iresponderapp.adapter.MediaPreviewAdapter;
import com.example.iresponderapp.supabase.FinalReportDraft;
import com.example.iresponderapp.supabase.SupabaseAuthRepository;
import com.example.iresponderapp.supabase.SupabaseFinalReportDraftsRepository;
import com.example.iresponderapp.supabase.SupabaseIncidentsRepository;
import com.example.iresponderapp.supabase.SupabaseStorageRepository;
import com.example.iresponderapp.supabase.SupabaseUnitReportsRepository;
import com.example.iresponderapp.util.ReportDraftManager;

import org.json.JSONArray;
import org.json.JSONObject;

import kotlin.Unit;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

public class BfpReportFormActivity extends AppCompatActivity {

    private static final String TAG = "BfpReportForm";
    private Map<String,Object> retainedDetails = new HashMap<>();

    private TextView formIncidentType, formIncidentDateTime, formReportedBy, formIncidentDescription;
    private TextView formIncidentAddress, formCoordinates, formIncidentCasualties;

    private EditText editFireLocation, editNumberOfVictims, editAlarmType, editBfpNarrative;
    private EditText editBfpCallReceived, editBfpSceneArrival;
    private Spinner spinnerOperation, spinnerRescueType, spinnerAreaOwnership, spinnerClassOfFire;
    private View layoutFireOnlyFields, layoutRescueTypeField;
    private TextView labelFireLocation;
    private Button btnSubmit, btnSaveAsDraft;
    
    // Media capture
    private Button btnCapturePhoto, btnCaptureVideo;
    private TextView tvMediaCount;
    private RecyclerView recyclerMediaPreview;
    private MediaPreviewAdapter mediaPreviewAdapter;
    private List<Uri> capturedMediaUris = new ArrayList<>();
    private Uri photoUri;
    private ActivityResultLauncher<Uri> takePictureLauncher;
    private ActivityResultLauncher<Intent> takeVideoLauncher;
    private List<String> uploadedMediaUrls = new ArrayList<>();

    private ArrayAdapter<String> operationAdapter;
    private ArrayAdapter<String> rescueTypeAdapter;
    private ArrayAdapter<String> areaOwnershipAdapter;
    private ArrayAdapter<String> classOfFireAdapter;

    private static final String AGENCY_TYPE = "BFP";
    
    private String incidentKey;
    private SupabaseIncidentsRepository incidentsRepository;
    private SupabaseUnitReportsRepository reportsRepository;
    private SupabaseAuthRepository authRepository;
    private SupabaseFinalReportDraftsRepository draftsRepository;
    private SupabaseStorageRepository storageRepository;
    private String currentResponderUid;
    
    private ReportDraftManager draftManager;
    private boolean isReadOnlyMode = false;
    private boolean isDraftMode = false;
    private boolean hasSavedDraftOperation = false;
    private boolean draftCheckPending = false;
    private boolean isSavingFinalDraft = false;
    private boolean isSubmittingReport = false;
    private com.example.iresponderapp.util.FieldReportSubmissionGate fieldReportGate;
    private boolean isReportSubmitted = false;

    // Intent data
    private String incidentType;
    private String incidentReporter;
    private String incidentAddress;
    private String incidentDescription;
    private String incidentCreatedAt;
    private String incidentArrivedAt;
    private String incidentCasualtiesCategory;
    private Integer incidentCasualtiesCount;

    private boolean formInitialized;
    private final java.util.List<Runnable> pendingMediaResults = new java.util.ArrayList<>();

    private void handleMediaResult(Runnable result) {
        if (isFinishing() || isDestroyed()) return;
        if (formInitialized) result.run();
        else pendingMediaResults.add(result);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (savedInstanceState != null) {
            String savedPhoto = savedInstanceState.getString("pending_photo_uri");
            if (savedPhoto != null) photoUri = Uri.parse(savedPhoto);
        }
        // Activity-result launchers must be registered before the Activity starts.
        initCameraLaunchers();
        com.example.iresponderapp.util.FieldReportSubmissionGate.authorizeFormEntry(
                this, () -> {
                    initializeForm(savedInstanceState);
                    formInitialized = true;
                    for (Runnable result : pendingMediaResults) result.run();
                    pendingMediaResults.clear();
                });
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        if (photoUri != null) {
            outState.putString("pending_photo_uri", photoUri.toString());
        }
        super.onSaveInstanceState(outState);
    }

    private void initializeForm(Bundle savedInstanceState) {
        setContentView(R.layout.activity_bfp_report_form);
        com.example.iresponderapp.util.KeyboardInsets.install(this);

        incidentKey = getIntent().getStringExtra("INCIDENT_KEY");
        if (incidentKey == null) {
            Toast.makeText(this, "Incident ID missing.", Toast.LENGTH_LONG).show();
            finish();
            return;
        }

        // Get passed incident data
        incidentType = getIntent().getStringExtra("INCIDENT_TYPE");
        incidentReporter = getIntent().getStringExtra("INCIDENT_REPORTER");
        incidentAddress = getIntent().getStringExtra("INCIDENT_ADDRESS");
        incidentDescription = getIntent().getStringExtra("INCIDENT_DESCRIPTION");
        incidentCreatedAt = getIntent().getStringExtra("INCIDENT_CREATED_AT");
        incidentArrivedAt = getIntent().getStringExtra("INCIDENT_ARRIVED_AT");
        incidentCasualtiesCategory = getIntent().getStringExtra("INCIDENT_CASUALTIES_CATEGORY");
        if (getIntent().hasExtra("INCIDENT_CASUALTIES_COUNT")) {
            incidentCasualtiesCount = getIntent().getIntExtra("INCIDENT_CASUALTIES_COUNT", -1);
            if (incidentCasualtiesCount != null && incidentCasualtiesCount == -1) {
                incidentCasualtiesCount = null;
            }
        }

        IreportApp app = (IreportApp) getApplication();
        incidentsRepository = (SupabaseIncidentsRepository) app.getIncidentsRepository();
        reportsRepository = (SupabaseUnitReportsRepository) app.getUnitReportsRepository();
        authRepository = (SupabaseAuthRepository) app.getAuthRepository();
        draftsRepository = app.getFinalReportDraftsRepository();
        storageRepository = app.getStorageRepository();

        currentResponderUid = authRepository.getCurrentUserId();
        if (currentResponderUid == null) {
            currentResponderUid = "Unknown";
        }
        
        draftManager = new ReportDraftManager(this);
        
        // Initialize camera launchers

        initUiElements();

        // Check for Edit Mode (read-only for submitted reports)
        boolean isEditMode = getIntent().getBooleanExtra("IS_EDIT_MODE", false);
        isDraftMode = getIntent().getBooleanExtra("IS_DRAFT_MODE", false);
        
        if (isEditMode) {
            isReadOnlyMode = true;
            enableReadOnlyMode();
            // In edit mode, load incident data from database
            loadIncidentData();
            loadSubmittedReportData();
        } else if (isDraftMode) {
            // In draft mode, load and allow editing
            draftCheckPending = true;
            loadIncidentData();
            loadDraftData();
            btnSaveAsDraft.setVisibility(android.view.View.GONE);
            btnSubmit.setText("Submit Report");
        } else {
            // In create mode, load header data from intent & smart auto-fills (all editable)
            draftCheckPending = true;
            loadIncidentDataFromIntent();
            applyBfpAutofills();
            checkAndRestoreDraft();
        }

        btnSubmit.setOnClickListener(v -> validateAndSubmit());
        fieldReportGate = new com.example.iresponderapp.util.FieldReportSubmissionGate(
                this, reportsRepository, incidentKey, btnSubmit);
        btnSaveAsDraft.setOnClickListener(v -> saveAsFinalDraft());
    }

    private void initUiElements() {
        formIncidentType = findViewById(R.id.formIncidentType);
        formIncidentDateTime = findViewById(R.id.formIncidentDateTime);
        formReportedBy = findViewById(R.id.formReportedBy);
        formIncidentDescription = findViewById(R.id.formIncidentDescription);
        formIncidentAddress = findViewById(R.id.formIncidentAddress);
        formCoordinates = findViewById(R.id.formCoordinates);
        formIncidentCasualties = findViewById(R.id.formIncidentCasualties);

        editFireLocation = findViewById(R.id.editFireLocation);
        editBfpCallReceived = findViewById(R.id.editBfpCallReceived);
        editBfpSceneArrival = findViewById(R.id.editBfpSceneArrival);
        editBfpNarrative = findViewById(R.id.editBfpNarrative);
        setupBfpTimePicker(editBfpCallReceived);
        setupBfpTimePicker(editBfpSceneArrival);
        spinnerOperation = findViewById(R.id.spinnerBfpOperation);
        spinnerRescueType = findViewById(R.id.spinnerBfpRescueType);
        layoutFireOnlyFields = findViewById(R.id.layoutBfpFireOnlyFields);
        layoutRescueTypeField = findViewById(R.id.layoutBfpRescueTypeField);
        labelFireLocation = findViewById(R.id.labelFireLocation);
        spinnerAreaOwnership = findViewById(R.id.spinnerAreaOwnership);
        spinnerClassOfFire = findViewById(R.id.spinnerClassOfFire);
        editAlarmType = findViewById(R.id.editAlarmType);
        editNumberOfVictims = findViewById(R.id.editNumberOfVictims);
        
        // Setup multi-select for Alarm Type
        setupAlarmTypeMultiSelect();
        btnSubmit = findViewById(R.id.btnSubmitBfpReport);
        btnSaveAsDraft = findViewById(R.id.btnSaveAsDraft);
        
        // Media capture UI
        btnCapturePhoto = findViewById(R.id.btnCapturePhoto);
        btnCaptureVideo = findViewById(R.id.btnCaptureVideo);
        tvMediaCount = findViewById(R.id.tvMediaCount);
        recyclerMediaPreview = findViewById(R.id.recyclerMediaPreview);
        
        // Setup media preview RecyclerView
        recyclerMediaPreview.setLayoutManager(new LinearLayoutManager(this, LinearLayoutManager.HORIZONTAL, false));
        mediaPreviewAdapter = new MediaPreviewAdapter(this, capturedMediaUris, (position, uri) -> {
            capturedMediaUris.remove(position);
            mediaPreviewAdapter.notifyItemRemoved(position);
            updateMediaCount();
        });
        recyclerMediaPreview.setAdapter(mediaPreviewAdapter);
        
        // Setup camera button listeners
        btnCapturePhoto.setOnClickListener(v -> capturePhoto());
        btnCaptureVideo.setOnClickListener(v -> captureVideo());
        
        setupSpinners();
    }
    
    private void initCameraLaunchers() {
        takePictureLauncher = registerForActivityResult(new ActivityResultContracts.TakePicture(), result -> handleMediaResult(() -> {
            if (result && photoUri != null) {
                capturedMediaUris.add(photoUri);
                updateMediaCount();
                Toast.makeText(this, "Photo captured!", Toast.LENGTH_SHORT).show();
                uploadMediaToDraft(photoUri, capturedMediaUris.size() - 1);
            }
        }));

        takeVideoLauncher = registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> handleMediaResult(() -> {
            if (result.getResultCode() == RESULT_OK && result.getData() != null) {
                Uri videoUri = result.getData().getData();
                if (videoUri != null) {
                    capturedMediaUris.add(videoUri);
                    updateMediaCount();
                    Toast.makeText(this, "Video recorded!", Toast.LENGTH_SHORT).show();
                    uploadMediaToDraft(videoUri, capturedMediaUris.size() - 1);
                }
            }
        }));
    }
    
    private void updateMediaCount() {
        int count = capturedMediaUris.size();
        if (count == 0) {
            tvMediaCount.setText("No media attached");
            recyclerMediaPreview.setVisibility(View.GONE);
        } else {
            tvMediaCount.setText(count + " media file(s) attached");
            recyclerMediaPreview.setVisibility(View.VISIBLE);
            mediaPreviewAdapter.notifyDataSetChanged();
        }
    }
    
    private void capturePhoto() {
        try {
            File photoFile = createMediaFile("BFP_IMG_", ".jpg", Environment.DIRECTORY_PICTURES);
            photoUri = FileProvider.getUriForFile(this, "com.example.iresponderapp.fileprovider", photoFile);
            takePictureLauncher.launch(photoUri);
        } catch (IOException ex) {
            Log.e(TAG, "Error creating image file", ex);
            Toast.makeText(this, "Error: Could not create image file", Toast.LENGTH_SHORT).show();
        }
    }

    private void captureVideo() {
        Intent takeVideoIntent = new Intent(MediaStore.ACTION_VIDEO_CAPTURE);
        takeVideoIntent.putExtra(MediaStore.EXTRA_DURATION_LIMIT, 60); // 60 seconds max
        if (takeVideoIntent.resolveActivity(getPackageManager()) != null) {
            takeVideoLauncher.launch(takeVideoIntent);
        } else {
            Toast.makeText(this, "No video app available", Toast.LENGTH_SHORT).show();
        }
    }

    private File createMediaFile(String prefix, String suffix, String directory) throws IOException {
        String timeStamp = new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date());
        String fileName = prefix + timeStamp + "_";
        File storageDir = getExternalFilesDir(directory);
        return File.createTempFile(fileName, suffix, storageDir);
    }

    private void setupAlarmTypeMultiSelect() {
        String[] alarmTypes = getResources().getStringArray(R.array.alarm_type_options);
        boolean[] checkedItems = new boolean[alarmTypes.length];
        ArrayList<Integer> userSelectedItems = new ArrayList<>();

        editAlarmType.setOnClickListener(v -> {
            // Re-calculate checked state based on current text
            String currentText = editAlarmType.getText().toString();
            userSelectedItems.clear();
            for(int i = 0; i < alarmTypes.length; i++) {
                if(currentText.contains(alarmTypes[i])) {
                    checkedItems[i] = true;
                    userSelectedItems.add(i);
                } else {
                    checkedItems[i] = false;
                }
            }

            AlertDialog.Builder builder = new AlertDialog.Builder(BfpReportFormActivity.this);
            builder.setTitle("Select Type of Alarm");
            builder.setMultiChoiceItems(alarmTypes, checkedItems, (dialogInterface, position, isChecked) -> {
                if (isChecked) {
                    userSelectedItems.add(position);
                } else {
                    userSelectedItems.remove(Integer.valueOf(position));
                }
            });
            builder.setPositiveButton("OK", (dialogInterface, which) -> {
                StringBuilder selectedText = new StringBuilder();
                for (int i = 0; i < userSelectedItems.size(); i++) {
                    selectedText.append(alarmTypes[userSelectedItems.get(i)]);
                    if (i != userSelectedItems.size() - 1) {
                        selectedText.append(", ");
                    }
                }
                editAlarmType.setText(selectedText.toString());
            });
            builder.setNegativeButton("Dismiss", (dialog, i) -> dialog.dismiss());
            builder.setNeutralButton("Clear All", (dialog, which) -> {
                for (int i = 0; i < checkedItems.length; i++) {
                    checkedItems[i] = false;
                }
                userSelectedItems.clear();
                editAlarmType.setText("");
            });
            builder.create().show();
        });
    }

    private void setupSpinners() {
        String[] operationOptions = {
            "Select Operation",
            "Fire",
            "Technical rescue",
            "Other emergency"
        };
        operationAdapter = new ArrayAdapter<>(this, android.R.layout.simple_spinner_item, operationOptions);
        operationAdapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        if (spinnerOperation != null) {
            spinnerOperation.setAdapter(operationAdapter);
            spinnerOperation.setOnItemSelectedListener(new android.widget.AdapterView.OnItemSelectedListener() {
                @Override public void onItemSelected(android.widget.AdapterView<?> parent, View view, int pos, long id) {
                    if (pos > 0) {
                        hasSavedDraftOperation = true;
                    }
                    updateOperationVisibility();
                }
                @Override public void onNothingSelected(android.widget.AdapterView<?> parent) {}
            });
        }

        String[] rescueTypeOptions = {
            "Select Rescue Type",
            "HazMat",
            "Road traffic accident",
            "Collapsed structure",
            "Mountain rescue",
            "Water rescue",
            "Swift water",
            "High angle",
            "Confined space",
            "Other"
        };
        rescueTypeAdapter = new ArrayAdapter<>(this, android.R.layout.simple_spinner_item, rescueTypeOptions);
        rescueTypeAdapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        if (spinnerRescueType != null) {
            spinnerRescueType.setAdapter(rescueTypeAdapter);
        }

        // Class of Fire options (standard fire classification)
        String[] classOfFireOptions = {
            "Select Class",
            "Unknown",
            "Class A - Ordinary Combustibles (Wood, Paper, Cloth)",
            "Class B - Flammable Liquids (Gasoline, Oil, Paint)",
            "Class C - Electrical Equipment",
            "Class D - Combustible Metals",
            "Class K - Cooking Oils and Fats"
        };
        
        classOfFireAdapter = new ArrayAdapter<>(this, android.R.layout.simple_spinner_item, classOfFireOptions);
        classOfFireAdapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        spinnerClassOfFire.setAdapter(classOfFireAdapter);
        
        // Area Ownership options
        String[] areaOwnershipOptions = {
            "Select Ownership",
            "Residential - Private",
            "Residential - Rental",
            "Commercial - Private",
            "Commercial - Rental",
            "Industrial",
            "Government Property",
            "Public Area",
            "Agricultural Land",
            "Other"
        };
        
        areaOwnershipAdapter = new ArrayAdapter<>(this, android.R.layout.simple_spinner_item, areaOwnershipOptions);
        areaOwnershipAdapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        spinnerAreaOwnership.setAdapter(areaOwnershipAdapter);
        updateOperationVisibility();
    }

    private String selectedBfpOperation() {
        return spinnerOperation == null ? "" : com.example.iresponderapp.util.MdrrmoFormValues.selectedValue(spinnerOperation.getSelectedItem());
    }

    private String selectedBfpRescueType() {
        return spinnerRescueType == null ? "" : com.example.iresponderapp.util.MdrrmoFormValues.selectedValue(spinnerRescueType.getSelectedItem());
    }

    private void updateOperationVisibility() {
        String op = selectedBfpOperation();
        boolean isRescue = "Technical rescue".equalsIgnoreCase(op);
        boolean isOther = "Other emergency".equalsIgnoreCase(op);
        if (layoutFireOnlyFields != null) {
            layoutFireOnlyFields.setVisibility((isRescue || isOther) ? View.GONE : View.VISIBLE);
        }
        if (layoutRescueTypeField != null) {
            layoutRescueTypeField.setVisibility(isRescue ? View.VISIBLE : View.GONE);
        }
        if (labelFireLocation != null) {
            labelFireLocation.setText((isRescue || isOther) ? "Incident Location *" : "Fire Location *");
        }
    }

    private void setupBfpTimePicker(EditText target) {
        if (target == null) return;
        target.setOnClickListener(v -> {
            if (isReadOnlyMode) return;
            java.util.Calendar cal = java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("Asia/Manila"));
            int hour = cal.get(java.util.Calendar.HOUR_OF_DAY);
            int minute = cal.get(java.util.Calendar.MINUTE);
            String current = target.getText().toString().trim();
            if (current.matches("\\d{1,2}:\\d{2}")) {
                String[] parts = current.split(":");
                try {
                    hour = Integer.parseInt(parts[0]);
                    minute = Integer.parseInt(parts[1]);
                } catch (NumberFormatException ignored) { }
            }
            new android.app.TimePickerDialog(this, (view, h, m) ->
                    target.setText(String.format(Locale.US, "%02d:%02d", h, m)), hour, minute, true).show();
        });
    }

    private String formatPhtHHMM(String isoTimestamp) {
        if (isoTimestamp == null || isoTimestamp.trim().isEmpty()) return "";
        try {
            Date parsed = com.example.iresponderapp.util.IncidentTimeFormatter.parse(isoTimestamp);
            if (parsed != null) {
                SimpleDateFormat fmt = new SimpleDateFormat("HH:mm", Locale.US);
                fmt.setTimeZone(java.util.TimeZone.getTimeZone("Asia/Manila"));
                return fmt.format(parsed);
            }
        } catch (Exception ignored) { }
        return "";
    }

    private String buildPhtIsoFromHHMM(String hhmm, String referenceIso) {
        String trimmed = hhmm == null ? "" : hhmm.trim();
        if (!trimmed.matches("\\d{1,2}:\\d{2}")) return "";
        String[] parts = trimmed.split(":");
        String normalizedTime = String.format(Locale.US, "%02d:%02d:00+08:00",
                Integer.parseInt(parts[0]), Integer.parseInt(parts[1]));
        SimpleDateFormat dateFmt = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        dateFmt.setTimeZone(java.util.TimeZone.getTimeZone("Asia/Manila"));
        Date refDate = new Date();
        if (referenceIso != null && !referenceIso.trim().isEmpty()) {
            try {
                Date parsed = com.example.iresponderapp.util.IncidentTimeFormatter.parse(referenceIso);
                if (parsed != null) refDate = parsed;
            } catch (Exception ignored) { }
        }
        return dateFmt.format(refDate) + "T" + normalizedTime;
    }

    private void applyBfpAutofills() {
        if (editBfpCallReceived != null && editBfpCallReceived.getText().toString().trim().isEmpty()) {
            String hhmm = formatPhtHHMM(incidentCreatedAt);
            if (!hhmm.isEmpty()) editBfpCallReceived.setText(hhmm);
        }
        if (editBfpSceneArrival != null && editBfpSceneArrival.getText().toString().trim().isEmpty()) {
            String hhmm = formatPhtHHMM(incidentArrivedAt);
            if (!hhmm.isEmpty()) editBfpSceneArrival.setText(hhmm);
        }
        if (spinnerOperation != null && incidentDescription != null
                && !isDraftMode && !hasSavedDraftOperation && selectedBfpOperation().isEmpty()) {
            String desc = incidentDescription.toLowerCase(Locale.US);
            boolean mentionsFire = desc.contains("fire") || desc.contains("smoke") || desc.contains("flame") || desc.contains("sunog") || desc.contains("burn");
            boolean mentionsRescue = desc.contains("rescue") || desc.contains("trapped") || desc.contains("extricat") || desc.contains("collapsed") || desc.contains("pinned");
            if (mentionsRescue && !mentionsFire) {
                setSpinnerValue(spinnerOperation, "Technical rescue");
                updateOperationVisibility();
            }
        }
    }

    private Map<String, Object> buildBfpStatisticsMap() {
        Map<String, Object> stats = new HashMap<>();
        Object existing = retainedDetails.get("bfp_statistics");
        if (existing instanceof Map) {
            for (Map.Entry<?, ?> entry : ((Map<?, ?>) existing).entrySet()) {
                if (entry.getKey() != null && entry.getValue() != null) {
                    stats.put(String.valueOf(entry.getKey()), entry.getValue());
                }
            }
        }
        String op = selectedBfpOperation();
        if (!op.isEmpty()) stats.put("operation", op);
        String rescue = selectedBfpRescueType();
        if ("Technical rescue".equalsIgnoreCase(op) && !rescue.isEmpty()) {
            stats.put("rescueType", rescue);
        } else if (!"Technical rescue".equalsIgnoreCase(op)) {
            stats.remove("rescueType");
        }
        String callRefIso = incidentCreatedAt;
        if (callRefIso == null || callRefIso.trim().isEmpty()) {
            String intentDateTime = getIntent() != null ? getIntent().getStringExtra("INCIDENT_DATE_TIME") : null;
            if (intentDateTime != null && !intentDateTime.trim().isEmpty()) {
                callRefIso = intentDateTime;
            } else if (incidentArrivedAt != null && !incidentArrivedAt.trim().isEmpty()) {
                callRefIso = incidentArrivedAt;
            } else {
                Object existingCall = stats.get("callReceivedAt");
                if (existingCall instanceof String && !((String) existingCall).trim().isEmpty()) {
                    callRefIso = (String) existingCall;
                }
            }
        }
        String callIso = editBfpCallReceived != null
                ? buildPhtIsoFromHHMM(editBfpCallReceived.getText().toString(), callRefIso)
                : "";
        if (!callIso.isEmpty()) {
            stats.put("callReceivedAt", callIso);
        } else if (!stats.containsKey("callReceivedAt") && callRefIso != null && !callRefIso.trim().isEmpty()) {
            try {
                Date parsed = com.example.iresponderapp.util.IncidentTimeFormatter.parse(callRefIso);
                if (parsed != null) {
                    SimpleDateFormat phtFmt = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:00+08:00", Locale.US);
                    phtFmt.setTimeZone(java.util.TimeZone.getTimeZone("Asia/Manila"));
                    stats.put("callReceivedAt", phtFmt.format(parsed));
                }
            } catch (Exception ignored) { }
        }
        String arrivalRefIso = (incidentArrivedAt != null && !incidentArrivedAt.trim().isEmpty())
                ? incidentArrivedAt
                : callRefIso;
        if (arrivalRefIso == null || arrivalRefIso.trim().isEmpty()) {
            Object existingArrival = stats.get("sceneArrivalAt");
            if (existingArrival instanceof String && !((String) existingArrival).trim().isEmpty()) {
                arrivalRefIso = (String) existingArrival;
            }
        }
        String arrivalIso = editBfpSceneArrival != null
                ? buildPhtIsoFromHHMM(editBfpSceneArrival.getText().toString(), arrivalRefIso)
                : "";
        if (!arrivalIso.isEmpty()) {
            stats.put("sceneArrivalAt", arrivalIso);
        } else if (!stats.containsKey("sceneArrivalAt") && incidentArrivedAt != null && !incidentArrivedAt.isEmpty()) {
            try {
                Date parsed = com.example.iresponderapp.util.IncidentTimeFormatter.parse(incidentArrivedAt);
                if (parsed != null) {
                    SimpleDateFormat phtFmt = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:00+08:00", Locale.US);
                    phtFmt.setTimeZone(java.util.TimeZone.getTimeZone("Asia/Manila"));
                    stats.put("sceneArrivalAt", phtFmt.format(parsed));
                }
            } catch (Exception ignored) { }
        }
        return stats;
    }
    
    private String reportReceivedTime(String value) {
        if (value == null) return "Not recorded";
        for (String pattern : new String[]{"yyyy-MM-dd'T'HH:mm:ss.SSSSSSXXX", "yyyy-MM-dd'T'HH:mm:ss.SSSXXX", "yyyy-MM-dd'T'HH:mm:ssXXX"}) {
            try {
                // Trim sub-millisecond precision; SimpleDateFormat interprets it as milliseconds.
                String normalized = value.replaceFirst("(\\.\\d{3})\\d+", "$1");
                SimpleDateFormat source = new SimpleDateFormat(pattern.replace("SSSSSS", "SSS"), Locale.US);
                source.setLenient(false);
                Date date = source.parse(normalized);
                SimpleDateFormat display = new SimpleDateFormat("MMM d, yyyy\n h:mm a 'PHT'", Locale.US);
                display.setTimeZone(java.util.TimeZone.getTimeZone("Asia/Manila"));
                return display.format(date);
            } catch (Exception ignored) { }
        }
        return "Not recorded";
    }

    private void loadIncidentDataFromIntent() {
        // Format date/time
        String date = "N/A";
        String time = "";
        if (incidentCreatedAt != null && incidentCreatedAt.length() >= 16) {
            date = incidentCreatedAt.substring(0, 10);
            time = incidentCreatedAt.substring(11, 16);
        }
        
        formIncidentType.setText(incidentType != null ? incidentType : "FIRE");
        formIncidentDateTime.setText(reportReceivedTime(incidentCreatedAt));
        formReportedBy.setText(incidentReporter != null ? incidentReporter : "N/A");
        formIncidentDescription.setText(incidentDescription != null ? incidentDescription : "N/A");
        String cat = incidentCasualtiesCategory != null ? incidentCasualtiesCategory : "--";
        String cnt = incidentCasualtiesCount != null ? String.valueOf(incidentCasualtiesCount) : "--";
        formIncidentCasualties.setText("Category: " + cat + " | Count: " + cnt);
        formIncidentAddress.setText(incidentAddress != null ? incidentAddress : "N/A");
        formCoordinates.setText("See incident details");
        
        // Pre-fill fire location with incident address
        if (incidentAddress != null && !incidentAddress.isEmpty()) {
            editFireLocation.setText(incidentAddress);
        }
    }

    private void loadIncidentData() {
        incidentsRepository.loadIncidentByIdAsync(
                incidentKey,
                incident -> {
                    if (incident != null) {
                        String type = incident.getAgencyType();
                        String createdAt = incident.getCreatedAt();
                        String date = createdAt != null && createdAt.length() >= 10 ? createdAt.substring(0, 10) : "";
                        String time = createdAt != null && createdAt.length() >= 16 ? createdAt.substring(11, 16) : "";
                        String reporter = incident.getReporterName();
                        String address = incident.getLocationAddress();
                        String info = incident.getDescription();
                        incidentType = type;
                        incidentCreatedAt = createdAt;
                        incidentArrivedAt = incident.getFirstResponseAt();
                        incidentReporter = reporter;
                        incidentAddress = address;
                        incidentDescription = info;
                        Double lat = incident.getLatitude();
                        Double lon = incident.getLongitude();
                        String cat = incident.getCasualtiesCategory();
                        Integer cnt = incident.getCasualtiesCount();

                        formIncidentType.setText(type != null ? type : "Fire");
                        formIncidentDateTime.setText(reportReceivedTime(createdAt));
                        formReportedBy.setText(reporter != null ? reporter : "N/A");
                        formIncidentDescription.setText(info != null ? info : "N/A");
                        String catText = cat != null ? cat : "--";
                        String cntText = cnt != null ? String.valueOf(cnt) : "--";
                        formIncidentCasualties.setText("Category: " + catText + " | Count: " + cntText);
                        formIncidentAddress.setText(address != null ? address : "N/A");
                        String coords = (lat != null && lon != null) ? String.format("%.6f, %.6f", lat, lon) : "N/A";
                        formCoordinates.setText(coords);
                        if (!isReadOnlyMode) {
                            if (editFireLocation.getText().toString().trim().isEmpty() && address != null && !address.isEmpty()) {
                                editFireLocation.setText(address);
                            }
                            applyBfpAutofills();
                        }
                    }
                    return Unit.INSTANCE;
                },
                throwable -> Unit.INSTANCE
        );
    }

    private void showConfirmationDialog() {
        if (editFireLocation.getText().toString().trim().isEmpty()) {
            editFireLocation.setError("Required");
            return;
        }

        new AlertDialog.Builder(this)
                .setTitle("Submit Report")
                .setMessage("Are you sure you want to submit this report?")
                .setPositiveButton("Yes, Submit", (dialog, which) -> submitBfpReport())
                .setNegativeButton("Cancel", null)
                .show();
    }

    private void submitBfpReport() {
        if (isReadOnlyMode || isSubmittingReport) return;
        isSubmittingReport = true;
        fieldReportGate.run(this::beginBfpReportSubmission, () -> isSubmittingReport = false);
    }

    private void beginBfpReportSubmission() {
        isSubmittingReport = true;
        // Show uploading progress
        btnSubmit.setEnabled(false);
        btnSubmit.setText("Uploading...");
        
        // If there are media files to upload, upload them first
        if (!capturedMediaUris.isEmpty()) {
            uploadMediaFilesAndSubmit();
        } else {
            // No media to upload, submit directly
            submitReportWithMedia(new ArrayList<>());
        }
    }
    
    private void uploadMediaFilesAndSubmit() {
        uploadedMediaUrls.clear();
        uploadNextMedia(0);
    }
    
    private void uploadNextMedia(int index) {
        if (index >= capturedMediaUris.size()) {
            // All files uploaded, now submit the report
            submitReportWithMedia(uploadedMediaUrls);
            return;
        }
        
        Uri mediaUri = capturedMediaUris.get(index);
        
        // Check if this is already a remote URL (from restored draft)
        String uriString = mediaUri.toString();
        if (uriString.startsWith("http://") || uriString.startsWith("https://")) {
            // Already uploaded, just add to list and continue
            uploadedMediaUrls.add(uriString);
            Log.d(TAG, "Media already uploaded (from draft): " + uriString);
            uploadNextMedia(index + 1);
            return;
        }
        
        String fileName = generateMediaFileName(index, mediaUri);
        String resolvedContentType = getContentResolver().getType(mediaUri);
        final String contentType = resolvedContentType != null
                ? resolvedContentType
                : (fileName.endsWith(".mp4") ? "video/mp4" : "image/jpeg");

        new Thread(() -> {
            try {
                byte[] fileBytes = readBytesFromUri(mediaUri);
                if (isFinishing() || isDestroyed()) return;
                storageRepository.uploadFileAsync(
                        fileBytes,
                        fileName,
                        contentType,
                        url -> {
                            uploadedMediaUrls.add(url);
                            Log.d(TAG, "Uploaded media " + (index + 1) + "/" + capturedMediaUris.size() + ": " + url);
                            tvMediaCount.setText("Uploading " + (index + 2) + "/" + capturedMediaUris.size() + "...");
                            uploadNextMedia(index + 1);
                            return Unit.INSTANCE;
                        },
                        error -> {
                            Log.e(TAG, "Failed to upload media: " + error.getMessage());
                            isSubmittingReport = false;
                            if (!isFinishing() && !isDestroyed()) {
                                Toast.makeText(this, "Failed to upload media: " + error.getMessage(), Toast.LENGTH_SHORT).show();
                                if (fieldReportGate != null) fieldReportGate.refresh();
                                btnSubmit.setText("Submit Report");
                            }
                            return Unit.INSTANCE;
                        }
                );
            } catch (IOException e) {
                Log.e(TAG, "Error reading media file: " + e.getMessage());
                isSubmittingReport = false;
                runOnUiThread(() -> {
                    if (!isFinishing() && !isDestroyed()) {
                        Toast.makeText(this, "Error reading media file", Toast.LENGTH_SHORT).show();
                        if (fieldReportGate != null) fieldReportGate.refresh();
                        btnSubmit.setText("Submit Report");
                    }
                });
            }
        }).start();
    }
    
    private byte[] readBytesFromUri(Uri uri) throws IOException {
        InputStream inputStream = getContentResolver().openInputStream(uri);
        if (inputStream == null) throw new IOException("Cannot open input stream");
        
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        byte[] data = new byte[4096];
        int bytesRead;
        while ((bytesRead = inputStream.read(data, 0, data.length)) != -1) {
            buffer.write(data, 0, bytesRead);
        }
        inputStream.close();
        return buffer.toByteArray();
    }
    
    private String generateMediaFileName(int index, Uri uri) {
        String timestamp = new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date());
        String contentType = getContentResolver().getType(uri);
        String extension = ".jpg";
        if (contentType != null) {
            if (contentType.contains("video")) extension = ".mp4";
            else if (contentType.contains("png")) extension = ".png";
            else if (contentType.contains("webp")) extension = ".webp";
        }
        return "bfp/" + incidentKey + "/" + timestamp + "_" + index + "_" + java.util.UUID.randomUUID().toString().substring(0, 8) + extension;
    }
    
    private void uploadMediaToDraft(Uri mediaUri, int index) {
        if (mediaUri == null || isSubmittingReport || isReportSubmitted) return;
        new Thread(() -> {
            try {
                byte[] fileBytes = readBytesFromUri(mediaUri);
                String fileName = "drafts/" + generateMediaFileName(index, mediaUri);
                String contentType = getContentResolver().getType(mediaUri);
                if (contentType == null) {
                    contentType = fileName.endsWith(".mp4") ? "video/mp4" : "image/jpeg";
                }
                storageRepository.uploadFileAsync(fileBytes, fileName, contentType,
                    url -> {
                        if (isFinishing() || isDestroyed() || isReportSubmitted) return Unit.INSTANCE;
                        int uriIndex = capturedMediaUris.indexOf(mediaUri);
                        if (uriIndex != -1) {
                            capturedMediaUris.set(uriIndex, Uri.parse(url));
                            Log.d(TAG, "Draft media uploaded: " + url);
                        }
                        if (!isSubmittingReport && !isReportSubmitted) {
                            saveDraftToServer();
                        }
                        return Unit.INSTANCE;
                    },
                    error -> {
                        Log.e(TAG, "Failed to upload draft media: " + error.getMessage());
                        if (!isFinishing() && !isDestroyed()) {
                            Toast.makeText(this, "Warning: Failed to backup evidence", Toast.LENGTH_SHORT).show();
                        }
                        return Unit.INSTANCE;
                    }
                );
            } catch (IOException e) {
                Log.e(TAG, "Error reading media file for draft: " + e.getMessage());
            }
        }).start();
    }
    
    private void submitReportWithMedia(List<String> mediaUrls) {
        isSubmittingReport = true;
        Map<String, Object> reportDetails = new HashMap<>(retainedDetails);
        String op = selectedBfpOperation();
        boolean isFireOp = !"Technical rescue".equalsIgnoreCase(op) && !"Other emergency".equalsIgnoreCase(op);
        String victimsVal = editNumberOfVictims.getText().toString().trim();
        reportDetails.put("timestamp", new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(new Date()));
        reportDetails.put("fireLocation", editFireLocation.getText().toString().trim());
        reportDetails.put("narrative", editBfpNarrative != null ? editBfpNarrative.getText().toString().trim() : "");
        reportDetails.put("areaOwnership", com.example.iresponderapp.util.MdrrmoFormValues.selectedValue(spinnerAreaOwnership.getSelectedItem()));
        reportDetails.put("classOfFire", isFireOp ? com.example.iresponderapp.util.MdrrmoFormValues.selectedValue(spinnerClassOfFire.getSelectedItem()) : "");
        reportDetails.put("alarmType", isFireOp ? editAlarmType.getText().toString().trim() : "");
        reportDetails.put("number_of_victims", victimsVal);
        reportDetails.put("victims_count", victimsVal);
        Map<String, Object> bfpStats = buildBfpStatisticsMap();
        if (!bfpStats.isEmpty()) reportDetails.put("bfp_statistics", bfpStats);
        reportDetails.put("media_count", String.valueOf(mediaUrls.size()));
        reportDetails.put("media_urls", new JSONArray(mediaUrls).toString());

        reportsRepository.createOrUpdateReportAsync(
                incidentKey,
                "BFP",
                "Technical rescue".equalsIgnoreCase(op) ? "BFP Rescue Report" : "BFP Fire Report",
                reportDetails,
                unit -> {
                    markIncidentAsCompleted();
                    return Unit.INSTANCE;
                },
                throwable -> {
                    isSubmittingReport = false;
                    if (!isFinishing() && !isDestroyed()) {
                        Toast.makeText(this, "Failed to submit report: " + throwable.getMessage(), Toast.LENGTH_SHORT).show();
                        if (fieldReportGate != null) fieldReportGate.refresh();
                    }
                    return Unit.INSTANCE;
                }
        );
    }

    private void markIncidentAsCompleted() {
        isReportSubmitted = true;
        isSubmittingReport = false;
        draftManager.deleteDraft(incidentKey, AGENCY_TYPE);
        draftsRepository.deleteDraftAsync(incidentKey, unit -> Unit.INSTANCE, error -> Unit.INSTANCE);
        if (!isFinishing() && !isDestroyed()) {
            Toast.makeText(this, "Report submitted and assignment completed.", Toast.LENGTH_LONG).show();
            finish();
        }
    }
    
    private void validateAndSubmit() {
        if(!com.example.iresponderapp.util.ReportInputRules.validCount(editNumberOfVictims.getText().toString())) {
            editNumberOfVictims.setError("Enter a non-negative whole number up to 2147483647, or leave unknown");editNumberOfVictims.requestFocus();return;
        }
        String op = selectedBfpOperation();
        if (op.isEmpty()) {
            Toast.makeText(this, "Please select the operation performed", Toast.LENGTH_SHORT).show();
            return;
        }
        String fireLocation = editFireLocation.getText().toString().trim();
        if (fireLocation.isEmpty()) {
            editFireLocation.setError("Incident location is required");
            editFireLocation.requestFocus();
            Toast.makeText(this, "Please enter the incident location", Toast.LENGTH_SHORT).show();
            return;
        }
        if ("Fire".equalsIgnoreCase(op)) {
            if (com.example.iresponderapp.util.MdrrmoFormValues.selectedValue(spinnerClassOfFire.getSelectedItem()).isEmpty()) {
                Toast.makeText(this, "Please select the class of fire", Toast.LENGTH_SHORT).show();
                return;
            }
        } else if ("Technical rescue".equalsIgnoreCase(op)) {
            if (selectedBfpRescueType().isEmpty()) {
                Toast.makeText(this, "Please select the technical rescue type", Toast.LENGTH_SHORT).show();
                return;
            }
        }
        
        if (isDraftMode) {
            showDraftSubmitConfirmationDialog();
        } else {
            showConfirmationDialog();
        }
    }
    
    @Override
    protected void onResume() {
        super.onResume();
        if (isReadOnlyMode && fieldReportGate != null) {
            com.example.iresponderapp.util.FieldReportSubmissionGate.authorizeFormEntry(this, () -> {});
        }
        if (!isReadOnlyMode && !isSubmittingReport && fieldReportGate != null) fieldReportGate.refresh();
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (!isSavingFinalDraft && !isSubmittingReport && !isReportSubmitted) {
            saveDraftToServer();
        }
    }
    
    private void saveDraftToServer() {
        if (draftCheckPending || incidentKey == null || isReadOnlyMode) return;
        
        Map<String, Object> draftDetails = new HashMap<>(retainedDetails);
        draftDetails.put("fireLocation", editFireLocation.getText().toString());
        draftDetails.put("narrative", editBfpNarrative != null ? editBfpNarrative.getText().toString() : "");
        draftDetails.put("areaOwnership", com.example.iresponderapp.util.MdrrmoFormValues.selectedValue(spinnerAreaOwnership.getSelectedItem()));
        draftDetails.put("classOfFire", com.example.iresponderapp.util.MdrrmoFormValues.selectedValue(spinnerClassOfFire.getSelectedItem()));
        draftDetails.put("alarmType", editAlarmType.getText().toString());
        draftDetails.put("number_of_victims", editNumberOfVictims.getText().toString());
        draftDetails.put("victims_count", editNumberOfVictims.getText().toString());
        Map<String, Object> bfpStats = buildBfpStatisticsMap();
        if (!bfpStats.isEmpty()) draftDetails.put("bfp_statistics", bfpStats);
        draftDetails.put("media_count", String.valueOf(capturedMediaUris.size()));
        
        JSONArray mediaUrlsArray = new JSONArray();
        for (Uri uri : capturedMediaUris) {
            if (uri != null) mediaUrlsArray.put(uri.toString());
        }
        draftDetails.put("media_urls", mediaUrlsArray.toString());

        draftsRepository.saveDraftAsync(
                incidentKey,
                AGENCY_TYPE,
                draftDetails,
                "draft",
                unit -> {
                    Log.d(TAG, "Draft saved to server for incident: " + incidentKey);
                    saveLocalDraft();
                    return Unit.INSTANCE;
                },
                error -> {
                    Log.e(TAG, "Failed to save draft to server: " + error.getMessage());
                    saveLocalDraft();
                    return Unit.INSTANCE;
                }
        );
    }
    
    private void saveLocalDraft() {
        com.example.iresponderapp.util.FieldReportSubmissionGate.saveLocalDraftIfAuthorized(
            this, incidentKey, this::saveAuthorizedLocalDraft);
    }

    private void saveAuthorizedLocalDraft() {
        if (draftManager == null) return;
        
        ReportDraftManager.ReportDraft draft = new ReportDraftManager.ReportDraft();
        try {
            JSONObject data = new JSONObject(retainedDetails);
            data.put("fireLocation", editFireLocation.getText().toString());
            data.put("narrative", editBfpNarrative != null ? editBfpNarrative.getText().toString() : "");
            data.put("areaOwnership", com.example.iresponderapp.util.MdrrmoFormValues.selectedValue(spinnerAreaOwnership.getSelectedItem()));
            data.put("classOfFire", com.example.iresponderapp.util.MdrrmoFormValues.selectedValue(spinnerClassOfFire.getSelectedItem()));
            data.put("alarmType", editAlarmType.getText().toString());
            data.put("number_of_victims", editNumberOfVictims.getText().toString());
            Map<String, Object> bfpStats = buildBfpStatisticsMap();
            if (!bfpStats.isEmpty()) data.put("bfp_statistics", new JSONObject(bfpStats));
            JSONArray media = new JSONArray();
            for (Uri uri : capturedMediaUris) if (uri != null) media.put(uri.toString());
            data.put("media_urls", media);
            draft.narrative = data.toString();
        } catch (Exception error) { Log.e(TAG, "Could not capture local BFP draft", error); return; }

        draftManager.saveDraft(incidentKey, AGENCY_TYPE, draft);
        Log.d(TAG, "Draft saved locally for incident: " + incidentKey);
    }
    
    private void checkAndRestoreDraft() {
        draftsRepository.getDraftAsync(
                incidentKey,
                serverDraft -> {
                    if (isFinishing() || isDestroyed()) return Unit.INSTANCE;
                    if (serverDraft != null) {
                        new AlertDialog.Builder(this)
                                .setTitle("Restore Draft")
                                .setMessage("You have a saved draft for this report. Would you like to restore it?")
                                .setPositiveButton("Restore", (dialog, which) -> restoreServerDraft(serverDraft))
                                .setNegativeButton("Discard", (dialog, which) -> {
                                    draftCheckPending = false;
                                    draftsRepository.deleteDraftAsync(incidentKey, u -> Unit.INSTANCE, e -> Unit.INSTANCE);
                                    draftManager.deleteDraft(incidentKey, AGENCY_TYPE);
                                })
                                .setCancelable(false)
                                .show();
                    } else {
                        checkLocalDraft();
                    }
                    return Unit.INSTANCE;
                },
                error -> {
                    if (isFinishing() || isDestroyed()) return Unit.INSTANCE;
                    Log.e(TAG, "Failed to check server draft: " + error.getMessage());
                    checkLocalDraft();
                    return Unit.INSTANCE;
                }
        );
    }
    
    private void checkLocalDraft() {
        if (isFinishing() || isDestroyed()) return;
        if (draftManager != null && draftManager.hasDraft(incidentKey, AGENCY_TYPE)) {
            new AlertDialog.Builder(this)
                    .setTitle("Restore Local Draft")
                    .setMessage("You have a locally saved draft. Would you like to restore it?")
                    .setPositiveButton("Restore", (dialog, which) -> restoreLocalDraft())
                    .setNegativeButton("Discard", (dialog, which) -> {
                        draftCheckPending = false;
                        draftManager.deleteDraft(incidentKey, AGENCY_TYPE);
                    })
                    .setCancelable(false)
                    .show();
        } else {
            draftCheckPending = false;
        }
    }
    
    private void applyBfpDetails(JSONObject details) {
        editFireLocation.setText(details.optString("fireLocation", ""));
        if (editBfpNarrative != null) editBfpNarrative.setText(details.optString("narrative", ""));
        setSpinnerValue(spinnerAreaOwnership, details.optString("areaOwnership", ""));
        setSpinnerValue(spinnerClassOfFire, details.optString("classOfFire", ""));
        editAlarmType.setText(details.optString("alarmType", ""));
        String victimsText = details.optString("victims_count", details.optString("number_of_victims", ""));
        editNumberOfVictims.setText(victimsText);
        JSONObject stats = details.optJSONObject("bfp_statistics");
        if (stats != null) {
            if (spinnerOperation != null) {
                setSpinnerValue(spinnerOperation, stats.optString("operation", ""));
                if (!selectedBfpOperation().isEmpty()) {
                    hasSavedDraftOperation = true;
                }
            }
            if (spinnerRescueType != null) setSpinnerValue(spinnerRescueType, stats.optString("rescueType", ""));
            if (editBfpCallReceived != null) {
                String callHhmm = formatPhtHHMM(stats.optString("callReceivedAt", ""));
                if (!callHhmm.isEmpty()) editBfpCallReceived.setText(callHhmm);
            }
            if (editBfpSceneArrival != null) {
                String arrHhmm = formatPhtHHMM(stats.optString("sceneArrivalAt", ""));
                if (!arrHhmm.isEmpty()) editBfpSceneArrival.setText(arrHhmm);
            }
        } else if (spinnerOperation != null && (!details.optString("classOfFire", "").isEmpty() || !details.optString("alarmType", "").isEmpty())) {
            setSpinnerValue(spinnerOperation, "Fire");
            hasSavedDraftOperation = true;
        }
        updateOperationVisibility();
    }

    private void restoreServerDraft(FinalReportDraft serverDraft) {
        draftCheckPending = false;
        try {
            String detailsJson = serverDraft.getDraftDetails().toString();
            JSONObject details = new JSONObject(detailsJson);
            @SuppressWarnings("unchecked")
            Map<String, Object> parsed = new com.google.gson.Gson().fromJson(detailsJson, java.util.HashMap.class);
            retainedDetails = parsed != null ? parsed : new HashMap<>();
            applyBfpDetails(details);
            
            String mediaUrlsStr = details.optString("media_urls", "[]");
            JSONArray mediaUrlsArray = new JSONArray(mediaUrlsStr);
            List<Uri> preservedFresh = new ArrayList<>();
            for (Uri existing : capturedMediaUris) {
                if (existing != null && !existing.toString().startsWith("http")) preservedFresh.add(existing);
            }
            capturedMediaUris.clear();
            for (int i = 0; i < mediaUrlsArray.length(); i++) {
                String urlStr = mediaUrlsArray.getString(i);
                if (!urlStr.isEmpty()) {
                    capturedMediaUris.add(Uri.parse(urlStr));
                }
            }
            for (Uri fresh : preservedFresh) {
                if (!capturedMediaUris.contains(fresh)) capturedMediaUris.add(fresh);
            }
            updateMediaCount();
            
            Toast.makeText(this, "Draft restored from server", Toast.LENGTH_SHORT).show();
        } catch (Exception e) {
            Log.e(TAG, "Error restoring server draft: " + e.getMessage());
            Toast.makeText(this, "Error restoring draft", Toast.LENGTH_SHORT).show();
        }
    }
    
    private void restoreLocalDraft() {
        draftCheckPending = false;
        ReportDraftManager.ReportDraft draft = draftManager.loadDraft(incidentKey, AGENCY_TYPE);
        if (draft == null || draft.narrative == null) return;
        
        if (draft.narrative.trim().startsWith("{")) {
            try {
                JSONObject data = new JSONObject(draft.narrative);
                @SuppressWarnings("unchecked")
                Map<String, Object> parsed = new com.google.gson.Gson().fromJson(draft.narrative, java.util.HashMap.class);
                retainedDetails = parsed != null ? parsed : new HashMap<>();
                applyBfpDetails(data);
                JSONArray media = data.optJSONArray("media_urls");
                List<Uri> preservedFresh = new ArrayList<>();
                for (Uri existing : capturedMediaUris) {
                    if (existing != null && !existing.toString().startsWith("http")) preservedFresh.add(existing);
                }
                capturedMediaUris.clear();
                if (media != null) for (int i = 0; i < media.length(); i++) capturedMediaUris.add(Uri.parse(media.getString(i)));
                for (Uri fresh : preservedFresh) if (!capturedMediaUris.contains(fresh)) capturedMediaUris.add(fresh);
                updateMediaCount();
                Toast.makeText(this, "Draft restored", Toast.LENGTH_SHORT).show();
                return;
            } catch (Exception error) { Log.e(TAG, "Could not restore BFP draft", error); return; }
        }
        // Older pipe-delimited drafts remain readable.
        String[] parts = draft.narrative.split("\\|", -1);
        if (parts.length >= 1) editFireLocation.setText(parts[0]);
        if (parts.length >= 2) setSpinnerValue(spinnerAreaOwnership, parts[1]);
        if (parts.length >= 3) setSpinnerValue(spinnerClassOfFire, parts[2]);
        if (parts.length >= 4) editNumberOfVictims.setText(parts[3]);
        
        Toast.makeText(this, "Draft restored from local storage", Toast.LENGTH_SHORT).show();
    }
    
    private void enableReadOnlyMode() {
        btnSubmit.setVisibility(android.view.View.GONE);
        btnSaveAsDraft.setVisibility(android.view.View.GONE);
        btnCapturePhoto.setVisibility(android.view.View.GONE);
        btnCaptureVideo.setVisibility(android.view.View.GONE);
        
        editFireLocation.setEnabled(false);
        if (editBfpCallReceived != null) editBfpCallReceived.setEnabled(false);
        if (editBfpSceneArrival != null) editBfpSceneArrival.setEnabled(false);
        if (editBfpNarrative != null) editBfpNarrative.setEnabled(false);
        if (spinnerOperation != null) spinnerOperation.setEnabled(false);
        if (spinnerRescueType != null) spinnerRescueType.setEnabled(false);
        spinnerAreaOwnership.setEnabled(false);
        spinnerClassOfFire.setEnabled(false);
        editAlarmType.setEnabled(false);
        editNumberOfVictims.setEnabled(false);
        
        editFireLocation.setBackgroundColor(0xFFF5F5F5);
        if (editBfpNarrative != null) editBfpNarrative.setBackgroundColor(0xFFF5F5F5);
        spinnerAreaOwnership.setBackgroundColor(0xFFF5F5F5);
        spinnerClassOfFire.setBackgroundColor(0xFFF5F5F5);
        editAlarmType.setBackgroundColor(0xFFF5F5F5);
        editNumberOfVictims.setBackgroundColor(0xFFF5F5F5);
        
        // Set adapter to read-only mode
        if (mediaPreviewAdapter != null) {
            mediaPreviewAdapter.setReadOnly(true);
        }
    }
    
    private void loadSubmittedReportData() {
        reportsRepository.loadReportByIncidentIdAsync(
                incidentKey,
                report -> {
                    if (report != null && report.getDetails() != null) {
                        try {
                            String detailsJson = report.getDetails().toString();
                            Log.d(TAG, "Loading report details: " + detailsJson);
                            JSONObject details = new JSONObject(detailsJson);
                            @SuppressWarnings("unchecked")
                            Map<String, Object> parsed = new com.google.gson.Gson().fromJson(detailsJson, java.util.HashMap.class);
                            retainedDetails = parsed != null ? parsed : new HashMap<>();
                            applyBfpDetails(details);
                            
                            // Load Media Evidence
                            String mediaUrlsStr = details.optString("media_urls", "[]");
                            JSONArray mediaUrlsArray = new JSONArray(mediaUrlsStr);
                            capturedMediaUris.clear();
                            if (mediaUrlsArray.length() > 0) {
                                for (int i = 0; i < mediaUrlsArray.length(); i++) {
                                    String url = mediaUrlsArray.getString(i);
                                    if (!url.isEmpty()) {
                                        capturedMediaUris.add(Uri.parse(url));
                                    }
                                }
                                updateMediaCount();
                            } else {
                                tvMediaCount.setText("No media attached");
                                recyclerMediaPreview.setVisibility(View.GONE);
                            }
                        } catch (Exception e) {
                            Log.e(TAG, "Error parsing report details: " + e.getMessage());
                        }
                    }
                    return Unit.INSTANCE;
                },
                throwable -> {
                    Log.e(TAG, "Failed to load report: " + throwable.getMessage());
                    Toast.makeText(this, "Failed to load report data", Toast.LENGTH_SHORT).show();
                    return Unit.INSTANCE;
                }
        );
    }
    
    private void setSpinnerValue(Spinner spinner, String value) {
        value=com.example.iresponderapp.util.MdrrmoFormValues.selectedValue(value);
        if(value.isEmpty()){spinner.setSelection(0);return;}
        ArrayList<String> options=new ArrayList<>();for(int i=0;i<spinner.getCount();i++)options.add(spinner.getItemAtPosition(i).toString());
        int index=com.example.iresponderapp.util.ReportInputRules.optionIndex(options,value,spinner==spinnerClassOfFire);
        if(index>=0){spinner.setSelection(index);return;}
        // Keep unrecognized historical text as an explicit option; never guess a replacement.
        options.add(value);ArrayAdapter<String> adapter=new ArrayAdapter<>(this,android.R.layout.simple_spinner_item,options);
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);spinner.setAdapter(adapter);spinner.setSelection(options.size()-1);
    }
    
    private void loadDraftData() {
        draftsRepository.getDraftAsync(
                incidentKey,
                draft -> {
                    if (draft != null) {
                        restoreServerDraft(draft);
                    } else {
                        draftCheckPending = false;
                    }
                    return Unit.INSTANCE;
                },
                error -> {
                    draftCheckPending = false;
                    Log.e(TAG, "Failed to load draft: " + error.getMessage());
                    if (!isFinishing() && !isDestroyed()) {
                        Toast.makeText(this, "Failed to load draft data", Toast.LENGTH_SHORT).show();
                    }
                    return Unit.INSTANCE;
                }
        );
    }
    
    private void showDraftSubmitConfirmationDialog() {
        new AlertDialog.Builder(this)
                .setTitle("Submit Draft as Final Report")
                .setMessage("This will submit your draft as a final report. You will not be able to edit it after submission. Continue?")
                .setPositiveButton("Yes, Submit", (dialog, which) -> submitBfpReport())
                .setNegativeButton("Cancel", null)
                .show();
    }
    
    private void saveAsFinalDraft() {
        if (isReadOnlyMode) return;
        String fireLocation = editFireLocation.getText().toString().trim();
        
        if (fireLocation.isEmpty()) {
            new AlertDialog.Builder(this)
                    .setTitle("Incomplete Report")
                    .setMessage("At minimum, the fire location must be filled in to save as draft. Would you like to continue?")
                    .setPositiveButton("Continue Anyway", (dialog, which) -> confirmSaveAsFinalDraft())
                    .setNegativeButton("Cancel", null)
                    .show();
            return;
        }
        
        confirmSaveAsFinalDraft();
    }
    
    private void confirmSaveAsFinalDraft() {
        new AlertDialog.Builder(this)
                .setTitle("Save as Draft")
                .setMessage("This will save your report as a draft. You can edit and submit it later from My Reports. Continue?")
                .setPositiveButton("Save Draft", (dialog, which) -> performSaveAsFinalDraft())
                .setNegativeButton("Cancel", null)
                .show();
    }
    
    private void performSaveAsFinalDraft() {
        isSavingFinalDraft = true;
        btnSaveAsDraft.setEnabled(false);
        btnSubmit.setEnabled(false);
        btnSaveAsDraft.setText("Saving...");
        
        if (!capturedMediaUris.isEmpty()) {
            uploadMediaFilesForDraft();
        } else {
            saveFinalDraftWithMedia(new ArrayList<>());
        }
    }
    
    private void uploadMediaFilesForDraft() {
        uploadedMediaUrls.clear();
        uploadNextMediaForDraft(0);
    }
    
    private void uploadNextMediaForDraft(int index) {
        if (index >= capturedMediaUris.size()) {
            saveFinalDraftWithMedia(uploadedMediaUrls);
            return;
        }
        
        Uri mediaUri = capturedMediaUris.get(index);
        String uriString = mediaUri.toString();
        
        if (uriString.startsWith("http://") || uriString.startsWith("https://")) {
            uploadedMediaUrls.add(uriString);
            uploadNextMediaForDraft(index + 1);
            return;
        }
        
        String fileName = "drafts/" + generateMediaFileName(index, mediaUri);
        String resolvedContentType = getContentResolver().getType(mediaUri);
        final String contentType = resolvedContentType != null
                ? resolvedContentType
                : (fileName.endsWith(".mp4") ? "video/mp4" : "image/jpeg");

        new Thread(() -> {
            try {
                byte[] fileBytes = readBytesFromUri(mediaUri);
                if (isFinishing() || isDestroyed()) return;
                storageRepository.uploadFileAsync(
                        fileBytes,
                        fileName,
                        contentType,
                        url -> {
                            uploadedMediaUrls.add(url);
                            Log.d(TAG, "Draft media uploaded " + (index + 1) + "/" + capturedMediaUris.size());
                            uploadNextMediaForDraft(index + 1);
                            return Unit.INSTANCE;
                        },
                        error -> {
                            isSavingFinalDraft = false;
                            Log.e(TAG, "Failed to upload draft media: " + error.getMessage());
                            runOnUiThread(() -> {
                                if (!isFinishing() && !isDestroyed()) {
                                    Toast.makeText(this, "Failed to upload media: " + error.getMessage(), Toast.LENGTH_SHORT).show();
                                    btnSaveAsDraft.setEnabled(true);
                                    if (fieldReportGate != null) fieldReportGate.refresh();
                                    btnSaveAsDraft.setText("Save Draft");
                                }
                            });
                            return Unit.INSTANCE;
                        }
                );
            } catch (IOException e) {
                isSavingFinalDraft = false;
                Log.e(TAG, "Error reading media file for draft: " + e.getMessage());
                runOnUiThread(() -> {
                    if (!isFinishing() && !isDestroyed()) {
                        Toast.makeText(this, "Error reading media file", Toast.LENGTH_SHORT).show();
                        btnSaveAsDraft.setEnabled(true);
                        if (fieldReportGate != null) fieldReportGate.refresh();
                        btnSaveAsDraft.setText("Save Draft");
                    }
                });
            }
        }).start();
    }
    
    private void saveFinalDraftWithMedia(List<String> mediaUrls) {
        Map<String, Object> draftDetails = new HashMap<>(retainedDetails);
        draftDetails.put("fireLocation", editFireLocation.getText().toString().trim());
        draftDetails.put("narrative", editBfpNarrative != null ? editBfpNarrative.getText().toString().trim() : "");
        draftDetails.put("areaOwnership", com.example.iresponderapp.util.MdrrmoFormValues.selectedValue(spinnerAreaOwnership.getSelectedItem()));
        draftDetails.put("classOfFire", com.example.iresponderapp.util.MdrrmoFormValues.selectedValue(spinnerClassOfFire.getSelectedItem()));
        draftDetails.put("alarmType", editAlarmType.getText().toString());
        draftDetails.put("number_of_victims", editNumberOfVictims.getText().toString().trim());
        draftDetails.put("victims_count", editNumberOfVictims.getText().toString().trim());
        Map<String, Object> bfpStats = buildBfpStatisticsMap();
        if (!bfpStats.isEmpty()) draftDetails.put("bfp_statistics", bfpStats);
        draftDetails.put("media_count", String.valueOf(mediaUrls.size()));
        draftDetails.put("media_urls", new JSONArray(mediaUrls).toString());
        
        draftsRepository.saveDraftAsync(
                incidentKey,
                AGENCY_TYPE,
                draftDetails,
                "draft",
                unit -> {
                    runOnUiThread(() -> {
                        Toast.makeText(this, "Report saved as draft successfully!", Toast.LENGTH_LONG).show();
                        draftManager.deleteDraft(incidentKey, AGENCY_TYPE);
                        navigateToFormsTab();
                    });
                    return Unit.INSTANCE;
                },
                error -> {
                    isSavingFinalDraft = false;
                    runOnUiThread(() -> {
                        Log.e(TAG, "Failed to save final draft: " + error.getMessage());
                        Toast.makeText(this, "Failed to save draft: " + error.getMessage(), Toast.LENGTH_LONG).show();
                        btnSaveAsDraft.setEnabled(true);
                        if (fieldReportGate != null) fieldReportGate.refresh();
                        btnSaveAsDraft.setText("Save Draft");
                    });
                    return Unit.INSTANCE;
                }
        );
    }
    
    private void navigateToFormsTab() {
        Intent intent = new Intent(this, ResponderDashboard.class);
        intent.putExtra("NAVIGATE_TO_FORMS", true);
        intent.setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        startActivity(intent);
        finish();
    }
}
