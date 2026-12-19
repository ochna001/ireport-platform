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
import android.view.View;
import android.widget.AdapterView;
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

import android.util.Log;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;

import kotlin.Unit;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

public class MdrrmoDisasterReportFormActivity extends AppCompatActivity {

    private static final String TAG = "MdrrmoDisasterReport";
    private static final String AGENCY_TYPE = "mdrrmo";

    // UI Elements
    private Spinner spinnerDisasterType, spinnerDamageLevel, spinnerCasualtiesCategory;
    private boolean restoringDetails;
    private String lastDerivedCategory="";
    private EditText editDisasterTypeOther, editAffectedArea;
    private EditText editCasualtiesDead, editCasualtiesInjured, editCasualtiesMissing;
    private EditText editFamiliesAffected, editIndividualsAffected, editCasualtiesCount;
    private TextView formIncidentCasualties;
    private String incidentCasualtiesCategory;
    private Integer incidentCasualtiesCount;
    private EditText editDamageDetails, editNarrative;
    private Button btnSubmit, btnSaveAsDraft, btnCapturePhoto, btnCaptureVideo;
    private TextView tvMediaCount;
    private RecyclerView recyclerMediaPreview;
    private MediaPreviewAdapter mediaPreviewAdapter;

    private List<Uri> capturedMediaUris = new ArrayList<>();
    private List<String> uploadedMediaUrls = new ArrayList<>();
    private Uri photoUri;
    private ActivityResultLauncher<Uri> takePictureLauncher;
    private ActivityResultLauncher<Intent> takeVideoLauncher;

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
    private boolean isSavingFinalDraft = false;
    private boolean isSubmittingReport = false;
    private com.example.iresponderapp.util.FieldReportSubmissionGate fieldReportGate;
    private boolean isReportSubmitted = false;
    private boolean draftCheckPending = true;
    private boolean redirectingDraft;

    // Intent data
    private String incidentType;
    private String incidentAddress;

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
        if (photoUri != null) outState.putString("pending_photo_uri", photoUri.toString());
        super.onSaveInstanceState(outState);
    }

    private void initializeForm(Bundle savedInstanceState) {
        setContentView(R.layout.activity_mdrrmo_disaster_report_form);
        com.example.iresponderapp.util.KeyboardInsets.install(this);

        incidentKey = getIntent().getStringExtra("INCIDENT_KEY");
        if (incidentKey == null) { finish(); return; }

        incidentType = getIntent().getStringExtra("INCIDENT_TYPE");
        incidentAddress = getIntent().getStringExtra("INCIDENT_ADDRESS");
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

        initUiElements();
        initMediaPreview();
        setupDisasterTypeSpinner();

        // Pre-fill affected area & smart disaster type from incident
        if (incidentAddress != null && !incidentAddress.isEmpty()) {
            editAffectedArea.setText(incidentAddress);
        }
        String incidentDescription = getIntent().getStringExtra("INCIDENT_DESCRIPTION");
        if (!getIntent().getBooleanExtra("IS_EDIT_MODE", false)
                && !getIntent().getBooleanExtra("IS_DRAFT_MODE", false)
                && incidentDescription != null) {
            String desc = incidentDescription.toLowerCase(Locale.US);
            if (desc.contains("flood") || desc.contains("baha") || desc.contains("inundat")) {
                setSpinnerValue(spinnerDisasterType, "Flooding");
            } else if (desc.contains("landslide") || desc.contains("mudslide")) {
                setSpinnerValue(spinnerDisasterType, "Landslide");
            } else if (desc.contains("earthquake") || desc.contains("lindol") || desc.contains("tremor")) {
                setSpinnerValue(spinnerDisasterType, "Earthquake");
            } else if (desc.contains("typhoon") || desc.contains("bagyo") || desc.contains("storm")) {
                setSpinnerValue(spinnerDisasterType, "Typhoon");
            } else if (desc.contains("volcan") || desc.contains("ashfall")) {
                setSpinnerValue(spinnerDisasterType, "Volcanic Activity");
            } else if (desc.contains("fire") || desc.contains("sunog")) {
                setSpinnerValue(spinnerDisasterType, "Fire");
            }
        }
        
        // Display resident-reported casualties
        String catText = incidentCasualtiesCategory != null ? incidentCasualtiesCategory : "--";
        String cntText = incidentCasualtiesCount != null && incidentCasualtiesCount >= 0 ? String.valueOf(incidentCasualtiesCount) : "--";
        formIncidentCasualties.setText("Category: " + catText + " | Count: " + cntText);

        boolean isEditMode = getIntent().getBooleanExtra("IS_EDIT_MODE", false);
        isDraftMode = getIntent().getBooleanExtra("IS_DRAFT_MODE", false);
        
        if (isEditMode) {
            isReadOnlyMode = true;
            enableReadOnlyMode();
            loadIncidentHeaderFromRepo();
            loadSubmittedReportData();
        } else if (isDraftMode) {
            loadIncidentHeaderFromRepo();
            loadDraftData();
            btnSaveAsDraft.setVisibility(View.GONE);
            btnSubmit.setText("Submit Report");
        } else {
            checkAndRestoreDraft();
        }

        btnSubmit.setOnClickListener(v -> validateAndSubmit());
        fieldReportGate = new com.example.iresponderapp.util.FieldReportSubmissionGate(
                this, reportsRepository, incidentKey, btnSubmit);
        btnSaveAsDraft.setOnClickListener(v -> saveAsFinalDraft());
    }

    private void initUiElements() {
        spinnerDisasterType = findViewById(R.id.spinnerDisasterType);
        spinnerDamageLevel = findViewById(R.id.spinnerDamageLevel);
        spinnerCasualtiesCategory = findViewById(R.id.spinnerCasualtiesCategory);
        editDisasterTypeOther = findViewById(R.id.editDisasterTypeOther);
        editAffectedArea = findViewById(R.id.editAffectedArea);
        
        editCasualtiesDead = findViewById(R.id.editCasualtiesDead);
        editCasualtiesInjured = findViewById(R.id.editCasualtiesInjured);
        editCasualtiesMissing = findViewById(R.id.editCasualtiesMissing);
        editFamiliesAffected = findViewById(R.id.editFamiliesAffected);
        editIndividualsAffected = findViewById(R.id.editIndividualsAffected);
        editCasualtiesCount = findViewById(R.id.editCasualtiesCount);
        editCasualtiesCount.addTextChangedListener(new android.text.TextWatcher(){public void beforeTextChanged(CharSequence s,int start,int count,int after){}public void afterTextChanged(android.text.Editable value){}public void onTextChanged(CharSequence s,int start,int before,int count){
            if(restoringDetails||isReadOnlyMode)return;
            String derived=com.example.iresponderapp.util.ReportInputRules.countBand(s.toString());
            if(!derived.isEmpty()){setSpinnerValue(spinnerCasualtiesCategory,derived);lastDerivedCategory=derived;}
            else if(getSpinnerValue(spinnerCasualtiesCategory).equals(lastDerivedCategory)){spinnerCasualtiesCategory.setSelection(0);lastDerivedCategory="";}
        }});
        formIncidentCasualties = findViewById(R.id.formIncidentCasualties);
        
        editDamageDetails = findViewById(R.id.editDamageDetails);
        editNarrative = findViewById(R.id.editNarrative);
        
        btnSubmit = findViewById(R.id.btnSubmitDisasterReport);
        btnSaveAsDraft = findViewById(R.id.btnSaveAsDraft);
        btnCapturePhoto = findViewById(R.id.btnCapturePhoto);
        btnCaptureVideo = findViewById(R.id.btnCaptureVideo);
        tvMediaCount = findViewById(R.id.tvMediaCount);
        recyclerMediaPreview = findViewById(R.id.recyclerMediaPreview);

        btnCapturePhoto.setOnClickListener(v -> capturePhoto());
        btnCaptureVideo.setOnClickListener(v -> captureVideo());
    }

    private void setupDisasterTypeSpinner() {
        spinnerDisasterType.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
            @Override
            public void onItemSelected(AdapterView<?> parent, View view, int position, long id) {
                String selected = parent.getItemAtPosition(position).toString();
                if ("Other".equalsIgnoreCase(selected)) {
                    editDisasterTypeOther.setVisibility(View.VISIBLE);
                } else {
                    editDisasterTypeOther.setVisibility(View.GONE);
                    editDisasterTypeOther.setText("");
                }
            }

            @Override
            public void onNothingSelected(AdapterView<?> parent) {
                editDisasterTypeOther.setVisibility(View.GONE);
            }
        });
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

    private void initMediaPreview() {
        recyclerMediaPreview.setLayoutManager(new LinearLayoutManager(this, LinearLayoutManager.HORIZONTAL, false));
        mediaPreviewAdapter = new MediaPreviewAdapter(this, capturedMediaUris, (position, uri) -> {
            capturedMediaUris.remove(position);
            mediaPreviewAdapter.notifyItemRemoved(position);
            updateMediaCount();
        });
        recyclerMediaPreview.setAdapter(mediaPreviewAdapter);
    }

    private void updateMediaCount() {
        int count = capturedMediaUris.size();
        if (count == 0) {
            tvMediaCount.setText("No documentation attached");
            recyclerMediaPreview.setVisibility(View.GONE);
        } else {
            tvMediaCount.setText(count + " documentation file(s)");
            recyclerMediaPreview.setVisibility(View.VISIBLE);
            mediaPreviewAdapter.notifyDataSetChanged();
        }
    }

    private void capturePhoto() {
        try {
            File photoFile = createMediaFile("IMG_", ".jpg", Environment.DIRECTORY_PICTURES);
            photoUri = FileProvider.getUriForFile(this, "com.example.iresponderapp.fileprovider", photoFile);
            takePictureLauncher.launch(photoUri);
        } catch (IOException ex) {
            Log.e(TAG, "Error creating image file", ex);
            Toast.makeText(this, "Error: Could not create image file", Toast.LENGTH_SHORT).show();
        }
    }

    private void captureVideo() {
        Intent takeVideoIntent = new Intent(MediaStore.ACTION_VIDEO_CAPTURE);
        takeVideoIntent.putExtra(MediaStore.EXTRA_DURATION_LIMIT, 60);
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

    private void validateAndSubmit() {
        // Validate disaster type
        if (getSpinnerValue(spinnerDisasterType).isEmpty()) {
            Toast.makeText(this, "Please select a disaster type", Toast.LENGTH_SHORT).show();
            return;
        }

        // Validate "Other" disaster type
        String disasterType = spinnerDisasterType.getSelectedItem().toString();
        if ("Other".equalsIgnoreCase(disasterType) && editDisasterTypeOther.getText().toString().trim().isEmpty()) {
            editDisasterTypeOther.setError("Please specify the disaster type");
            editDisasterTypeOther.requestFocus();
            return;
        }

        // Validate affected area
        if (editAffectedArea.getText().toString().trim().isEmpty()) {
            editAffectedArea.setError("Affected area is required");
            editAffectedArea.requestFocus();
            Toast.makeText(this, "Please enter the affected area", Toast.LENGTH_SHORT).show();
            return;
        }

        // Validate narrative
        String narrative = editNarrative.getText().toString().trim();
        if (narrative.isEmpty()) {
            editNarrative.setError("Narrative is required");
            editNarrative.requestFocus();
            Toast.makeText(this, "Please provide a narrative report", Toast.LENGTH_SHORT).show();
            return;
        }

        for (EditText field : new EditText[]{editCasualtiesDead,editCasualtiesInjured,editCasualtiesMissing,editFamiliesAffected,editIndividualsAffected,editCasualtiesCount}) {
            if (!com.example.iresponderapp.util.MdrrmoFormValues.validOptionalCount(field.getText().toString())) {
                field.setError("Enter a non-negative whole number, or leave blank if unknown");
                field.requestFocus();
                Toast.makeText(this,"Check the casualty and affected-person counts",Toast.LENGTH_SHORT).show();
                return;
            }
        }
        long compSum = 0;
        boolean hasComp = false;
        for (EditText cf : new EditText[]{editCasualtiesDead, editCasualtiesInjured, editCasualtiesMissing}) {
            String cv = cf.getText().toString().trim();
            if (!cv.isEmpty()) { compSum += Long.parseLong(cv); hasComp = true; }
        }
        String exactTotal = editCasualtiesCount.getText().toString().trim();
        if (!exactTotal.isEmpty() && hasComp && Long.parseLong(exactTotal) < compSum) {
            editCasualtiesCount.setError("Cannot be less than dead + injured + missing (" + compSum + ")");
            editCasualtiesCount.requestFocus();
            Toast.makeText(this, "Number of casualties cannot be less than dead + injured + missing (" + compSum + ").", Toast.LENGTH_LONG).show();
            return;
        }
        String effectiveCount = !exactTotal.isEmpty() ? exactTotal : (hasComp ? String.valueOf(compSum) : "");
        if (!com.example.iresponderapp.util.ReportInputRules.bandMatches(getSpinnerValue(spinnerCasualtiesCategory), effectiveCount)) {
            Toast.makeText(this, "The casualty range and exact count disagree. Check them before submitting.", Toast.LENGTH_LONG).show();
            spinnerCasualtiesCategory.requestFocus();
            return;
        }
        showConfirmationDialog();
    }

    private void showConfirmationDialog() {
        new AlertDialog.Builder(this)
                .setTitle("Submit Disaster Report")
                .setMessage("Are you sure you want to submit this disaster report?")
                .setPositiveButton("Yes, Submit", (dialog, which) -> submitReport())
                .setNegativeButton("Cancel", null)
                .show();
    }

    private void submitReport() {
        if (isReadOnlyMode || isSubmittingReport) return;
        isSubmittingReport = true;
        fieldReportGate.run(this::beginDisasterReportSubmission, () -> isSubmittingReport = false);
    }

    private void beginDisasterReportSubmission() {
        isSubmittingReport = true;
        btnSubmit.setEnabled(false);
        btnSubmit.setText("Uploading...");

        if (!capturedMediaUris.isEmpty()) {
            uploadMediaFilesAndSubmit();
        } else {
            submitReportWithMedia(new ArrayList<>());
        }
    }

    private void uploadMediaFilesAndSubmit() {
        uploadedMediaUrls.clear();
        uploadNextMedia(0);
    }

    private void uploadNextMedia(int index) {
        if (index >= capturedMediaUris.size()) {
            submitReportWithMedia(uploadedMediaUrls);
            return;
        }

        Uri mediaUri = capturedMediaUris.get(index);

        // Check if already a remote URL
        String uriString = mediaUri.toString();
        if (uriString.startsWith("http://") || uriString.startsWith("https://")) {
            uploadedMediaUrls.add(uriString);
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
                storageRepository.uploadFileAsync(fileBytes, fileName, contentType,
                    url -> {
                        uploadedMediaUrls.add(url);
                        tvMediaCount.setText("Uploading " + (index + 2) + "/" + capturedMediaUris.size() + "...");
                        uploadNextMedia(index + 1);
                        return Unit.INSTANCE;
                    },
                    error -> {
                        Log.e(TAG, "Failed to upload media: " + error.getMessage());
                        isSubmittingReport = false;
                        if (!isFinishing() && !isDestroyed()) {
                            Toast.makeText(this, "Failed to upload media", Toast.LENGTH_SHORT).show();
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
        }
        String uniqueSuffix = java.util.UUID.randomUUID().toString().substring(0, 8);
        return "mdrrmo_disaster/" + incidentKey + "/" + timestamp + "_" + index + "_" + uniqueSuffix + extension;
    }

    private void uploadMediaToDraft(Uri mediaUri, int index) {
        String fileName = "drafts/" + generateMediaFileName(index, mediaUri);
        String resolvedContentType = getContentResolver().getType(mediaUri);
        final String contentType = resolvedContentType != null
                ? resolvedContentType
                : (fileName.endsWith(".mp4") ? "video/mp4" : "image/jpeg");

        new Thread(() -> {
            try {
                byte[] fileBytes = readBytesFromUri(mediaUri);
                if (isFinishing() || isDestroyed() || isSubmittingReport || isReportSubmitted) return;
                storageRepository.uploadFileAsync(fileBytes, fileName, contentType,
                    url -> {
                        if (isFinishing() || isDestroyed() || isSubmittingReport || isReportSubmitted) return Unit.INSTANCE;
                        int uriIndex = capturedMediaUris.indexOf(mediaUri);
                        if (uriIndex != -1) {
                            capturedMediaUris.set(uriIndex, Uri.parse(url));
                        }
                        saveDraftToServer();
                        return Unit.INSTANCE;
                    },
                    error -> {
                        Log.e(TAG, "Failed to upload draft media: " + error.getMessage());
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
        Map<String, Object> reportDetails = new HashMap<>();

        reportDetails.put("timestamp", new SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.US).format(new Date()));
        reportDetails.put("report_type", "DISASTER");
        
        // Disaster type
        String disasterType = spinnerDisasterType.getSelectedItem().toString();
        if ("Other".equalsIgnoreCase(disasterType)) {
            disasterType = editDisasterTypeOther.getText().toString().trim();
        }
        reportDetails.put("disaster_type", disasterType);
        reportDetails.put("affected_area", editAffectedArea.getText().toString());

        // Casualties
        reportDetails.put("casualties_dead", getCountValue(editCasualtiesDead));
        reportDetails.put("casualties_injured", getCountValue(editCasualtiesInjured));
        reportDetails.put("casualties_missing", getCountValue(editCasualtiesMissing));
        reportDetails.put("families_affected", getCountValue(editFamiliesAffected));
        reportDetails.put("individuals_affected", getCountValue(editIndividualsAffected));
        reportDetails.put("casualties_count", getCountValue(editCasualtiesCount));
        reportDetails.put("casualties_category", getSpinnerValue(spinnerCasualtiesCategory));

        // Damage assessment
        reportDetails.put("damage_level", getSpinnerValue(spinnerDamageLevel));
        reportDetails.put("damage_details", editDamageDetails.getText().toString());

        // Narrative
        reportDetails.put("narrative", editNarrative.getText().toString());

        // Media
        reportDetails.put("media_count", String.valueOf(mediaUrls.size()));
        reportDetails.put("media_urls", new JSONArray(mediaUrls).toString());

        reportsRepository.createOrUpdateReportAsync(
                incidentKey,
                "MDRRMO",
                "MDRRMO Disaster Report",
                reportDetails,
                unit -> {
                    markIncidentAsCompleted();
                    return Unit.INSTANCE;
                },
                throwable -> {
                    isSubmittingReport = false;
                    Toast.makeText(this, "Failed to save: " + throwable.getMessage(), Toast.LENGTH_SHORT).show();
                    if (fieldReportGate != null) fieldReportGate.refresh();
                    btnSubmit.setText("Submit Disaster Report");
                    return Unit.INSTANCE;
                }
        );
    }

    private String getRecordedText(JSONObject details,String key) {
        return com.example.iresponderapp.util.MdrrmoFormValues.countText(details.opt(key));
    }

    private String getCountValue(EditText editText) {
        // Unknown and invalid drafts must not be rewritten as confirmed zero.
        return editText.getText().toString().trim();
    }

    private String getSpinnerValue(Spinner spinner) {
        return com.example.iresponderapp.util.MdrrmoFormValues.selectedValue(spinner == null ? null : spinner.getSelectedItem());
    }

    private void markIncidentAsCompleted() {
        isReportSubmitted = true;
        isSubmittingReport = false;
        draftManager.deleteDraft(incidentKey, "mdrrmo_disaster");
        draftsRepository.deleteDraftAsync(incidentKey, unit -> Unit.INSTANCE, error -> Unit.INSTANCE);
        if (!isFinishing() && !isDestroyed()) {
            Toast.makeText(this, "Report submitted and assignment completed.", Toast.LENGTH_LONG).show();
            finish();
        }
    }

    // --- Draft Management ---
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
        if (draftCheckPending || redirectingDraft) return;
        if (incidentKey == null || isReadOnlyMode) return;

        Map<String, Object> draftDetails = new HashMap<>();
        draftDetails.put("report_type", "DISASTER");
        
        String disasterType = getSpinnerValue(spinnerDisasterType);
        if ("Other".equalsIgnoreCase(disasterType)) {
            disasterType = editDisasterTypeOther.getText().toString().trim();
        }
        draftDetails.put("disaster_type", disasterType);
        draftDetails.put("disaster_type_position", spinnerDisasterType.getSelectedItemPosition());
        draftDetails.put("disaster_type_other", editDisasterTypeOther.getText().toString());
        draftDetails.put("affected_area", editAffectedArea.getText().toString());
        
        draftDetails.put("casualties_dead", editCasualtiesDead.getText().toString());
        draftDetails.put("casualties_injured", editCasualtiesInjured.getText().toString());
        draftDetails.put("casualties_missing", editCasualtiesMissing.getText().toString());
        draftDetails.put("families_affected", editFamiliesAffected.getText().toString());
        draftDetails.put("individuals_affected", editIndividualsAffected.getText().toString());
        draftDetails.put("casualties_count", editCasualtiesCount.getText().toString());
        draftDetails.put("casualties_category", getSpinnerValue(spinnerCasualtiesCategory));
        
        draftDetails.put("damage_level", getSpinnerValue(spinnerDamageLevel));
        draftDetails.put("damage_level_position", spinnerDamageLevel.getSelectedItemPosition());
        draftDetails.put("damage_details", editDamageDetails.getText().toString());
        draftDetails.put("narrative", editNarrative.getText().toString());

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
                    Log.d(TAG, "Draft saved to server");
                    saveLocalDraft(draftDetails);
                    return Unit.INSTANCE;
                },
                error -> {
                    Log.e(TAG, "Failed to save draft: " + error.getMessage());
                    saveLocalDraft(draftDetails);
                    return Unit.INSTANCE;
                }
        );
    }

    private void saveLocalDraft(Map<String, Object> draftDetails) {
        com.example.iresponderapp.util.FieldReportSubmissionGate.saveLocalDraftIfAuthorized(
                this, incidentKey, () -> {
                    if (draftManager == null) return;
                    ReportDraftManager.ReportDraft draft = new ReportDraftManager.ReportDraft();
                    draft.narrative = new JSONObject(draftDetails).toString();
                    draftManager.saveDraft(incidentKey, "mdrrmo_disaster", draft);
                });
    }

    private void checkAndRestoreDraft() {
        draftsRepository.getDraftAsync(
                incidentKey,
                serverDraft -> {
                    if (isFinishing() || isDestroyed()) return Unit.INSTANCE;
                    if (serverDraft != null) {
                        if (redirectDifferentDraft(serverDraft)) return Unit.INSTANCE;
                        new AlertDialog.Builder(this)
                                .setTitle("Restore Draft")
                                .setMessage("You have a saved draft for this disaster report. Would you like to restore it?")
                                .setPositiveButton("Restore", (dialog, which) -> restoreServerDraft(serverDraft))
                                .setNegativeButton("Discard", (dialog, which) -> {
                                    draftCheckPending = false;
                                    draftsRepository.deleteDraftAsync(incidentKey, u -> Unit.INSTANCE, e -> Unit.INSTANCE);
                                    if (draftManager != null) draftManager.deleteDraft(incidentKey, "mdrrmo_disaster");
                                })
                                .setCancelable(false)
                                .show();
                    } else {
                        draftCheckPending = false;
                        checkLocalDraft();
                    }
                    return Unit.INSTANCE;
                },
                error -> {
                    if (isFinishing() || isDestroyed()) return Unit.INSTANCE;
                    draftCheckPending = false;
                    Log.e(TAG, "Failed to check draft: " + error.getMessage());
                    checkLocalDraft();
                    return Unit.INSTANCE;
                }
        );
    }

    private void checkLocalDraft() {
        if (isFinishing() || isDestroyed()) return;
        if (draftManager != null && draftManager.hasDraft(incidentKey, "mdrrmo_disaster")) {
            new AlertDialog.Builder(this)
                    .setTitle("Restore Local Draft")
                    .setMessage("You have a locally saved draft for this disaster report. Would you like to restore it?")
                    .setPositiveButton("Restore", (dialog, which) -> restoreLocalDraft())
                    .setNegativeButton("Discard", (dialog, which) -> draftManager.deleteDraft(incidentKey, "mdrrmo_disaster"))
                    .setCancelable(false)
                    .show();
        }
    }

    private void restoreLocalDraft() {
        ReportDraftManager.ReportDraft draft = draftManager.loadDraft(incidentKey, "mdrrmo_disaster");
        if (draft == null || draft.narrative == null || !draft.narrative.trim().startsWith("{")) return;
        restoringDetails = true;
        try {
            JSONObject details = new JSONObject(draft.narrative);
            if (!com.example.iresponderapp.util.MdrrmoFormValues.selectedValue(details.optString("disaster_type", "")).isEmpty())
                setSpinnerValue(spinnerDisasterType, details.optString("disaster_type", ""));
            else
                spinnerDisasterType.setSelection(Math.max(0, Math.min(details.optInt("disaster_type_position", 0), spinnerDisasterType.getCount() - 1)));
            if (details.has("disaster_type_other")) editDisasterTypeOther.setText(details.optString("disaster_type_other", ""));
            editAffectedArea.setText(details.optString("affected_area", ""));
            editCasualtiesDead.setText(getRecordedText(details, "casualties_dead"));
            editCasualtiesInjured.setText(getRecordedText(details, "casualties_injured"));
            editCasualtiesMissing.setText(getRecordedText(details, "casualties_missing"));
            editFamiliesAffected.setText(getRecordedText(details, "families_affected"));
            editIndividualsAffected.setText(getRecordedText(details, "individuals_affected"));
            editCasualtiesCount.setText(getRecordedText(details, "casualties_count"));
            restoreCasualtyCategory(details);
            if (!getRecordedText(details, "damage_level").isEmpty()) setSpinnerValue(spinnerDamageLevel, getRecordedText(details, "damage_level"));
            else spinnerDamageLevel.setSelection(Math.max(0, Math.min(details.optInt("damage_level_position", 0), spinnerDamageLevel.getCount() - 1)));
            editDamageDetails.setText(details.optString("damage_details", ""));
            editNarrative.setText(details.optString("narrative", ""));
            JSONArray mediaUrlsArray = new JSONArray(details.optString("media_urls", "[]"));
            capturedMediaUris.clear();
            for (int i = 0; i < mediaUrlsArray.length(); i++) {
                String urlStr = mediaUrlsArray.optString(i, "");
                if (!urlStr.isEmpty()) capturedMediaUris.add(Uri.parse(urlStr));
            }
            updateMediaCount();
            Toast.makeText(this, "Draft restored from local storage", Toast.LENGTH_SHORT).show();
        } catch (Exception e) {
            Log.e(TAG, "Error restoring local disaster draft: " + e.getMessage());
        } finally {
            restoringDetails = false;
        }
    }

    private boolean redirectDifferentDraft(FinalReportDraft draft) {
        try {
            JSONObject details = new JSONObject(draft.getDraftDetails().toString());
            boolean disaster = com.example.iresponderapp.util.MdrrmoFormValues.isDisasterReport(
                    details.optString("report_type", ""), details.has("disaster_type") || details.has("disaster_type_position"));
            if (AGENCY_TYPE.equals(draft.getAgencyType()) && disaster == true) return false;
            redirectingDraft = true;
            if (AGENCY_TYPE.equals(draft.getAgencyType())) {
                Toast.makeText(this, "Opening the form for your existing draft", Toast.LENGTH_LONG).show();
                Intent intent = new Intent(getIntent());
                intent.setClass(this, MdrrmoReportFormActivity.class);
                startActivity(intent);
            } else {
                Toast.makeText(this, "A different agency draft exists. Open it from Forms.", Toast.LENGTH_LONG).show();
            }
            finish();
        } catch (Exception error) {
            Log.e(TAG, "Cannot safely read draft type", error);
            redirectingDraft = true;
            Toast.makeText(this, "Could not read the saved draft. Please reopen it from Forms.", Toast.LENGTH_LONG).show();
            finish();
        }
        return true;
    }

    private void restoreServerDraft(FinalReportDraft serverDraft) {
        if (redirectDifferentDraft(serverDraft)) return;
        draftCheckPending = false;
        restoringDetails=true;
        try {
            String detailsJson = serverDraft.getDraftDetails().toString();
            JSONObject details = new JSONObject(detailsJson);

            if (!com.example.iresponderapp.util.MdrrmoFormValues.selectedValue(details.optString("disaster_type", "")).isEmpty()) setSpinnerValue(spinnerDisasterType,details.optString("disaster_type", ""));
            else spinnerDisasterType.setSelection(Math.max(0,Math.min(details.optInt("disaster_type_position",0),spinnerDisasterType.getCount()-1)));
            if(details.has("disaster_type_other")) editDisasterTypeOther.setText(details.optString("disaster_type_other", ""));
            editAffectedArea.setText(details.optString("affected_area", ""));

            editCasualtiesDead.setText(getRecordedText(details,"casualties_dead"));
            editCasualtiesInjured.setText(getRecordedText(details,"casualties_injured"));
            editCasualtiesMissing.setText(getRecordedText(details,"casualties_missing"));
            editFamiliesAffected.setText(getRecordedText(details,"families_affected"));
            editIndividualsAffected.setText(getRecordedText(details,"individuals_affected"));
            editCasualtiesCount.setText(getRecordedText(details,"casualties_count"));
            restoreCasualtyCategory(details);

            if (!getRecordedText(details,"damage_level").isEmpty()) setSpinnerValue(spinnerDamageLevel,getRecordedText(details,"damage_level"));
            else spinnerDamageLevel.setSelection(Math.max(0,Math.min(details.optInt("damage_level_position",0),spinnerDamageLevel.getCount()-1)));
            editDamageDetails.setText(details.optString("damage_details", ""));
            editNarrative.setText(details.optString("narrative", ""));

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

            Toast.makeText(this, "Draft restored", Toast.LENGTH_SHORT).show();
        } catch (Exception e) {
            Log.e(TAG, "Error restoring draft: " + e.getMessage());
            Toast.makeText(this, "Error restoring draft", Toast.LENGTH_SHORT).show();
        } finally { restoringDetails=false;
        }
    }

    private void restoreCasualtyCategory(JSONObject details) {
        String value=getRecordedText(details,"casualties_category");
        if(value.isEmpty())value=com.example.iresponderapp.util.ReportInputRules.countBand(getRecordedText(details,"casualties_count"));
        if(value.isEmpty())spinnerCasualtiesCategory.setSelection(0);else setSpinnerValue(spinnerCasualtiesCategory,value);
    }

    // --- Read-Only Mode ---
    private void enableReadOnlyMode() {
        btnSaveAsDraft.setVisibility(View.GONE);
        btnSubmit.setVisibility(View.GONE);
        btnCapturePhoto.setVisibility(View.GONE);
        btnCaptureVideo.setVisibility(View.GONE);

        spinnerDisasterType.setEnabled(false);
        spinnerDamageLevel.setEnabled(false);
        spinnerCasualtiesCategory.setEnabled(false);
        editDisasterTypeOther.setEnabled(false);
        editAffectedArea.setEnabled(false);
        editCasualtiesDead.setEnabled(false);
        editCasualtiesInjured.setEnabled(false);
        editCasualtiesMissing.setEnabled(false);
        editFamiliesAffected.setEnabled(false);
        editIndividualsAffected.setEnabled(false);
        editCasualtiesCount.setEnabled(false);
        editDamageDetails.setEnabled(false);
        editNarrative.setEnabled(false);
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
                            JSONObject details = new JSONObject(detailsJson);

                            setSpinnerValue(spinnerDisasterType, details.optString("disaster_type", ""));
                            editAffectedArea.setText(details.optString("affected_area", ""));

                            editCasualtiesDead.setText(getRecordedText(details,"casualties_dead"));
                            editCasualtiesInjured.setText(getRecordedText(details,"casualties_injured"));
                            editCasualtiesMissing.setText(getRecordedText(details,"casualties_missing"));
                            editFamiliesAffected.setText(getRecordedText(details,"families_affected"));
                            editIndividualsAffected.setText(getRecordedText(details,"individuals_affected"));
                            editCasualtiesCount.setText(getRecordedText(details,"casualties_count"));
                            restoreCasualtyCategory(details);

                            setSpinnerValue(spinnerDamageLevel, details.optString("damage_level", ""));
                            editDamageDetails.setText(details.optString("damage_details", ""));
                            editNarrative.setText(details.optString("narrative", ""));

                            String mediaUrlsStr = details.optString("media_urls", "[]");
                            JSONArray mediaUrlsArray = new JSONArray(mediaUrlsStr);
                            capturedMediaUris.clear();
                            for (int i = 0; i < mediaUrlsArray.length(); i++) {
                                String urlStr = mediaUrlsArray.getString(i);
                                if (!urlStr.isEmpty()) {
                                    capturedMediaUris.add(Uri.parse(urlStr));
                                }
                            }
                            updateMediaCount();
                        } catch (Exception e) {
                            Log.e(TAG, "Error parsing report: " + e.getMessage());
                        }
                    }
                    return Unit.INSTANCE;
                },
                throwable -> {
                    Log.e(TAG, "Failed to load report: " + throwable.getMessage());
                    return Unit.INSTANCE;
                }
        );
    }

    private void setSpinnerValue(Spinner spinner, String value) {
        if (value == null || value.isEmpty()) return;
        for (int i = 0; i < spinner.getCount(); i++) {
            if (spinner.getItemAtPosition(i).toString().equalsIgnoreCase(value)) {
                spinner.setSelection(i);
                return;
            }
        }
        if(spinner==spinnerCasualtiesCategory){ArrayList<String> values=new ArrayList<>();for(int i=0;i<spinner.getCount();i++)values.add(spinner.getItemAtPosition(i).toString());values.add(value);spinner.setAdapter(new android.widget.ArrayAdapter<>(this,android.R.layout.simple_spinner_dropdown_item,values));spinner.setSelection(values.size()-1);return;}
        // If not found in spinner and it's disaster type, might be "Other"
        if (spinner == spinnerDisasterType) {
            // Set to "Other" and fill the text field
            for (int i = 0; i < spinner.getCount(); i++) {
                if ("Other".equalsIgnoreCase(spinner.getItemAtPosition(i).toString())) {
                    spinner.setSelection(i);
                    editDisasterTypeOther.setText(value);
                    editDisasterTypeOther.setVisibility(View.VISIBLE);
                    break;
                }
            }
        }
    }
    
    private Map<String, Object> buildDraftDetailsMap() {
        Map<String, Object> draftDetails = new HashMap<>();
        
        draftDetails.put("timestamp", new SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.US).format(new Date()));
        draftDetails.put("report_type", "DISASTER");
        
        String disasterType = getSpinnerValue(spinnerDisasterType);
        if ("Other".equalsIgnoreCase(disasterType)) {
            disasterType = editDisasterTypeOther.getText().toString().trim();
        }
        draftDetails.put("disaster_type", disasterType);
        draftDetails.put("affected_area", editAffectedArea.getText().toString());
        
        draftDetails.put("casualties_dead", getCountValue(editCasualtiesDead));
        draftDetails.put("casualties_injured", getCountValue(editCasualtiesInjured));
        draftDetails.put("casualties_missing", getCountValue(editCasualtiesMissing));
        draftDetails.put("families_affected", getCountValue(editFamiliesAffected));
        draftDetails.put("individuals_affected", getCountValue(editIndividualsAffected));
        draftDetails.put("casualties_count", getCountValue(editCasualtiesCount));
        draftDetails.put("casualties_category", getSpinnerValue(spinnerCasualtiesCategory));
        
        draftDetails.put("damage_level", getSpinnerValue(spinnerDamageLevel));
        draftDetails.put("damage_details", editDamageDetails.getText().toString());
        draftDetails.put("narrative", editNarrative.getText().toString());
        
        return draftDetails;
    }
    
    private void saveAsFinalDraft() {
        if (isReadOnlyMode) return;
        String affectedArea = editAffectedArea.getText().toString().trim();
        
        if (affectedArea.isEmpty()) {
            new AlertDialog.Builder(this)
                    .setTitle("Incomplete Report")
                    .setMessage("At minimum, the affected area must be filled in to save as draft. Would you like to continue?")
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

    private void loadIncidentHeaderFromRepo() {
        incidentsRepository.loadIncidentByIdAsync(
                incidentKey,
                incident -> {
                    if (incident != null && !isFinishing() && !isDestroyed()) {
                        incidentType = incident.getAgencyType();
                        incidentAddress = incident.getLocationAddress();
                        incidentCasualtiesCategory = incident.getCasualtiesCategory();
                        incidentCasualtiesCount = incident.getCasualtiesCount();
                        String catText = incidentCasualtiesCategory != null ? incidentCasualtiesCategory : "--";
                        String cntText = incidentCasualtiesCount != null && incidentCasualtiesCount >= 0
                                ? String.valueOf(incidentCasualtiesCount) : "--";
                        formIncidentCasualties.setText("Category: " + catText + " | Count: " + cntText);
                        if (!isReadOnlyMode && editAffectedArea.getText().toString().trim().isEmpty()
                                && incidentAddress != null && !incidentAddress.isEmpty()) {
                            editAffectedArea.setText(incidentAddress);
                        }
                    }
                    return Unit.INSTANCE;
                },
                throwable -> {
                    Log.e(TAG, "Failed to load incident header: " + throwable.getMessage());
                    return Unit.INSTANCE;
                }
        );
    }
    
    private void saveFinalDraftWithMedia(List<String> mediaUrls) {
        Map<String, Object> draftDetails = buildDraftDetailsMap();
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
                        draftManager.deleteDraft(incidentKey, "mdrrmo_disaster");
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
    
    private void loadDraftData() {
        draftsRepository.getDraftAsync(
                incidentKey,
                draft -> {
                    if (draft != null && AGENCY_TYPE.equalsIgnoreCase(draft.getAgencyType())) {
                        runOnUiThread(() -> restoreServerDraft(draft));
                    } else {
                        draftCheckPending = false;
                    }
                    return Unit.INSTANCE;
                },
                error -> {
                    draftCheckPending = false;
                    Log.e(TAG, "Failed to load draft: " + error.getMessage());
                    return Unit.INSTANCE;
                }
        );
    }
}
