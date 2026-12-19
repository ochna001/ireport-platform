package com.example.iresponderapp;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.Location;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.view.LayoutInflater;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.RadioGroup;
import android.widget.TextView;
import android.widget.Toast;

import com.example.iresponderapp.supabase.IncidentSummary;
import com.example.iresponderapp.supabase.ParticipatingStationAssignment;
import com.example.iresponderapp.supabase.IncidentStatusFormatter;
import com.example.iresponderapp.supabase.IncidentReferenceFormatter;
import com.example.iresponderapp.supabase.SupabaseAuthRepository;
import com.example.iresponderapp.supabase.SupabaseIncidentsRepository;
import com.example.iresponderapp.supabase.SupabaseNotificationsRepository;
import com.example.iresponderapp.supabase.SupabaseUnitReportsRepository;
import com.example.iresponderapp.supabase.FieldReportSubmissionPermission;
import com.example.iresponderapp.services.ArrivalEtaService;
import com.example.iresponderapp.services.DrivingRoute;
import com.google.android.gms.location.FusedLocationProviderClient;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.Priority;
import com.google.android.gms.tasks.CancellationTokenSource;

import kotlin.Unit;
import com.squareup.picasso.Picasso;

public class ResponderDetailActivity extends AppCompatActivity {

    private static final String TAG = "ResponderDetailAct";
    private static final float ARRIVAL_THRESHOLD_METERS = 20f;

    private SupabaseIncidentsRepository incidentsRepository;
    private SupabaseNotificationsRepository notificationsRepository;
    private SupabaseUnitReportsRepository reportPermissionsRepository;
    private FieldReportSubmissionPermission currentPermissions;

    // UI Elements
    private TextView detail_incidentCode, detail_status, detail_incidentType,
            detail_reporterName, detail_dateTime, detail_additionalInfo;
    private TextView detail_coordinate_display, detail_location_context, detail_address_full;
    private TextView detail_reporterContact, detail_casualties, detail_responseResources, detail_mediaCount;
    private ImageView detail_incidentImage, detail_mapImage;
    private LinearLayout mapClickableArea;
    private Button btnMarkArrived, btnAccomplishReport, btnNotifyBackup;
    private Button btnShareArrivalEta;
    private TextView detailLeadBadge;
    private Button btnAcceptAssignment;
    private TextView detailLeadAccessHint;
    
    // Timeline elements
    private TextView timeline_created_date;
    private LinearLayout timeline_assigned_row, timeline_inprogress_row, timeline_resolved_row;
    private TextView timeline_assigned_date, timeline_inprogress_date, timeline_resolved_date;

    // Data Variables
    private String incidentKey;
    private String currentIncidentStatus;
    private String incidentCode;
    private String incidentTypeStr; // To store the type (Crime, Fire, etc.)
    private String currentUserId;
    private String documentationAgency;
    private ParticipatingStationAssignment myAssignment;
    private boolean myAssignmentCompleted;
    private Double incidentLatitude;
    private Double incidentLongitude;
    
    // Incident data to pass to form
    private String incidentReporterName;
    private String incidentAddress;
    private String incidentDescription;
    private String incidentCreatedAt;
    private String incidentFirstResponseAt;
    private String incidentCasualtiesCategory;
    private Integer incidentCasualtiesCount;
    
    // Officer location
    private FusedLocationProviderClient fusedLocationClient;
    private Double officerLatitude;
    private Double officerLongitude;
    private ActivityResultLauncher<String[]> locationPermissionLauncher;
    private boolean shareEtaAfterPermission;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_responder_detail);
        com.example.iresponderapp.util.KeyboardInsets.install(this);

        // Initialize location services
        fusedLocationClient = LocationServices.getFusedLocationProviderClient(this);
        
        // Setup location permission launcher
        locationPermissionLauncher = registerForActivityResult(
            new ActivityResultContracts.RequestMultiplePermissions(),
            result -> {
                Boolean fineLocationGranted = result.getOrDefault(Manifest.permission.ACCESS_FINE_LOCATION, false);
                Boolean coarseLocationGranted = result.getOrDefault(Manifest.permission.ACCESS_COARSE_LOCATION, false);
                if (shareEtaAfterPermission) {
                    shareEtaAfterPermission = false;
                    if (Boolean.TRUE.equals(fineLocationGranted)) withLeadAccess(false, this::startSharingArrivalEta);
                    else Toast.makeText(this, "Precise location is needed to share the arrival estimate.", Toast.LENGTH_LONG).show();
                }
                if (fineLocationGranted != null && fineLocationGranted) {
                    getOfficerLocationAndUpdateMap();
                } else if (coarseLocationGranted != null && coarseLocationGranted) {
                    getOfficerLocationAndUpdateMap();
                }
            }
        );

        // --- 1. Initialize Views ---
        detail_incidentCode = findViewById(R.id.detail_incidentCode);
        detail_status = findViewById(R.id.detail_status);
        detail_incidentType = findViewById(R.id.detail_incidentType);
        detail_reporterName = findViewById(R.id.detail_reporterName);
        detail_dateTime = findViewById(R.id.detail_dateTime);
        detail_additionalInfo = findViewById(R.id.detail_additionalInfo);
        detail_reporterContact = findViewById(R.id.detail_reporterContact);
        detail_casualties = findViewById(R.id.detail_casualties);
        detail_responseResources = findViewById(R.id.detail_responseResources);
        detail_mediaCount = findViewById(R.id.detail_mediaCount);
        detail_incidentImage = findViewById(R.id.detail_incidentImage);

        detail_coordinate_display = findViewById(R.id.detail_coordinate_display);
        detail_location_context = findViewById(R.id.detail_location_context);
        detail_address_full = findViewById(R.id.detail_address_full);
        detail_mapImage = findViewById(R.id.detail_mapImage);
        mapClickableArea = findViewById(R.id.mapClickableArea);
        btnMarkArrived = findViewById(R.id.btnMarkArrived);
        btnShareArrivalEta = findViewById(R.id.btnShareArrivalEta);
        btnAccomplishReport = findViewById(R.id.btnAccomplishReport);
        btnNotifyBackup = findViewById(R.id.btnNotifyBackup);
        detailLeadBadge = findViewById(R.id.detailLeadBadge);
        findViewById(R.id.btnResidentChat).setOnClickListener(v -> {
            Intent chat = new Intent(this, IncidentTeamChatActivity.class);
            chat.putExtra("INCIDENT_KEY", incidentKey);
            chat.putExtra("RESIDENT_CHAT", true);
            startActivity(chat);
        });
        findViewById(R.id.btnTeamChat).setOnClickListener(v -> {
            Intent chat = new Intent(this, IncidentTeamChatActivity.class);
            chat.putExtra("INCIDENT_KEY", incidentKey);
            startActivity(chat);
        });
        btnAcceptAssignment = findViewById(R.id.btnAcceptAssignment);
        detailLeadAccessHint = findViewById(R.id.detailLeadAccessHint);
        btnMarkArrived.setVisibility(View.GONE);
        btnAccomplishReport.setVisibility(View.GONE);
        btnNotifyBackup.setVisibility(View.GONE);
        btnAcceptAssignment.setEnabled(false);
        findViewById(R.id.btnBack).setOnClickListener(v -> finish());

        // Timeline elements
        timeline_created_date = findViewById(R.id.timeline_created_date);
        timeline_assigned_row = findViewById(R.id.timeline_assigned_row);
        timeline_assigned_date = findViewById(R.id.timeline_assigned_date);
        timeline_inprogress_row = findViewById(R.id.timeline_inprogress_row);
        timeline_inprogress_date = findViewById(R.id.timeline_inprogress_date);
        timeline_resolved_row = findViewById(R.id.timeline_resolved_row);
        timeline_resolved_date = findViewById(R.id.timeline_resolved_date);

        // --- 2. Retrieve Data Passed from AlertFragment ---
        incidentKey = getIntent().getStringExtra("INCIDENT_KEY");
        incidentCode = getIntent().getStringExtra("INCIDENT_CODE");
        // Note: We don't rely on 'AGENCY' intent extra anymore, we will derive it from type.

        // --- 3. Initialize Supabase Repository (loaded in onResume to avoid duplicate initial fetches) ---
        if (incidentKey != null) {
            IreportApp app = (IreportApp) getApplication();
            SupabaseAuthRepository authRepository = (SupabaseAuthRepository) app.getAuthRepository();
            currentUserId = authRepository.getCurrentUserId();
            incidentsRepository = (SupabaseIncidentsRepository) app.getIncidentsRepository();
            notificationsRepository = app.getNotificationsRepository();
            reportPermissionsRepository = (SupabaseUnitReportsRepository) app.getUnitReportsRepository();
        } else {
            Toast.makeText(this, "Incident key missing.", Toast.LENGTH_SHORT).show();
            finish();
        }

        // --- 4. Setup Action Listeners ---
        btnMarkArrived.setOnClickListener(v -> handleMarkArrived());
        btnShareArrivalEta.setOnClickListener(v -> {
            if (ArrivalEtaService.isSharing(incidentKey)) {
                ArrivalEtaService.stop(this, incidentKey);
                btnShareArrivalEta.setText("Share live arrival estimate");
            } else {
                withLeadAccess(false, this::startSharingArrivalEta);
            }
        });
        btnAccomplishReport.setOnClickListener(v -> launchAgencyForm());
        btnNotifyBackup.setOnClickListener(v -> showBackupRequestDialog());
        btnAcceptAssignment.setOnClickListener(v -> acceptAssignment());

        // Map Click Listener
        mapClickableArea.setOnClickListener(v -> {
            if (incidentLatitude != null && incidentLongitude != null && incidentLatitude != 0.0 && incidentLongitude != 0.0) {
                openMap(incidentLatitude, incidentLongitude);
            } else {
                Toast.makeText(this, "Location coordinates invalid.", Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void loadIncidentDetails() {
        currentPermissions = null;
        applyLeadControls();
        final String requestedIncident = incidentKey;
        incidentsRepository.loadIncidentByIdAsync(
                incidentKey,
                incident -> {
                    if (isFinishing() || !requestedIncident.equals(incidentKey)) return Unit.INSTANCE;
                    if (incident != null) {
                        String status = incident.getStatus();
                        currentIncidentStatus = status;
                        incidentTypeStr = incident.getAgencyType(); // Get the type
                        String reporter = incident.getReporterName();
                        String createdAt = incident.getCreatedAt();
                        String date = createdAt != null && createdAt.length() >= 10 ? createdAt.substring(0, 10) : "--";
                        String time = createdAt != null && createdAt.length() >= 16 ? createdAt.substring(11, 16) : "--:--";
                        String address = incident.getLocationAddress();
                        String info = incident.getDescription();

                        // Debug logging
                        Log.d(TAG, "Status: " + status);
                        Log.d(TAG, "Agency Type: " + incidentTypeStr);
                        Log.d(TAG, "Media URLs: " + (incident.getMediaUrls() != null ? incident.getMediaUrls().size() : "null"));

                        // Coordinates
                        incidentLatitude = incident.getLatitude();
                        incidentLongitude = incident.getLongitude();
                        incidentCasualtiesCategory = incident.getCasualtiesCategory();
                        incidentCasualtiesCount = incident.getCasualtiesCount();
                        
                        // Store data for passing to form
                        incidentReporterName = reporter;
                        incidentAddress = address;
                        incidentDescription = info;
                        incidentCreatedAt = createdAt;

                        // Populate UI
                        incidentCode = IncidentReferenceFormatter.format(incident.getIncidentReference(), incident.getId());
                        detail_incidentCode.setText("Incident " + incidentCode);
                        com.example.iresponderapp.util.ResponderUi.status(detail_status,status,IncidentStatusFormatter.label(status));
                        detail_incidentType.setText("Type: " + (incidentTypeStr != null ? incidentTypeStr.toUpperCase() : "N/A"));
                        String reporterLabel = reporter != null ? reporter : "Unknown";
                        if (incident.getReporterAge() != null) {
                            reporterLabel += " (age " + incident.getReporterAge() + ")";
                        }
                        detail_reporterName.setText("Reporter: " + reporterLabel);
                        String reporterPhone = incident.getReporterPhone();
                        if (reporterPhone != null && !reporterPhone.trim().isEmpty()) {
                            detail_reporterContact.setText("Call reporter: " + reporterPhone);
                            detail_reporterContact.setEnabled(true);
                            detail_reporterContact.setOnClickListener(v -> startActivity(
                                    new Intent(Intent.ACTION_DIAL, Uri.parse("tel:" + reporterPhone))));
                        } else {
                            detail_reporterContact.setText("Contact: Not provided");
                            detail_reporterContact.setEnabled(false);
                        }
                        detail_dateTime.setText("Date/Time: " + formatTimelineDate(createdAt, "Time not recorded"));
                        detail_additionalInfo.setText("Additional Info: " + (info != null ? info : "N/A"));

                        Integer casualtyCount = incident.getCasualtiesCount();
                        String casualtyCategory = incident.getCasualtiesCategory();
                        if (casualtyCount != null || (casualtyCategory != null && !casualtyCategory.isEmpty())) {
                            String casualtyText = casualtyCount != null
                                    ? casualtyCount + (casualtyCount == 1 ? " person" : " people")
                                    : "Count not provided";
                            if (casualtyCategory != null && !casualtyCategory.isEmpty()) {
                                casualtyText += " • " + casualtyCategory.replace("_", " ");
                            }
                            detail_casualties.setText("Casualties: " + casualtyText);
                        } else {
                            detail_casualties.setText("Casualties: Not reported");
                        }

                        int officerCount = incident.getAssignedOfficerIds() != null
                                ? incident.getAssignedOfficerIds().size()
                                : (incident.getAssignedOfficerId() != null ? 1 : 0);
                        int resourceCount = incident.getAssignedResourceIds() != null
                                ? incident.getAssignedResourceIds().size() : 0;
                        String responseText = officerCount + (officerCount == 1 ? " officer" : " officers")
                                + " • " + resourceCount + (resourceCount == 1 ? " resource" : " resources");
                        if (incident.getAssignedStationId() != null) {
                            responseText += " • Station #" + incident.getAssignedStationId();
                        }
                        detail_responseResources.setText("Response team: " + responseText);

                        detail_address_full.setText("Address: " + (address != null ? address : "N/A"));
                        String coordDisplay = (incidentLatitude != null && incidentLongitude != null)
                                ? String.format("%.6f, %.6f", incidentLatitude, incidentLongitude) : "N/A";
                        detail_coordinate_display.setText(coordDisplay);
                        detail_location_context.setText("Camarines Norte, Philippines");

                        // Handle media URLs
                        int mediaCount = incident.getMediaUrls() != null ? incident.getMediaUrls().size() : 0;
                        detail_mediaCount.setText(mediaCount == 0 ? "No attachments"
                                : mediaCount + (mediaCount == 1 ? " attachment" : " attachments"));
                        if (mediaCount > 0) {
                            final String imageUrl = incident.getMediaUrls().get(0);
                            Picasso.get()
                                    .load(imageUrl)
                                    .placeholder(R.drawable.placeholder_image)
                                    .error(R.drawable.placeholder_image)
                                    .fit()
                                    .centerCrop()
                                    .into(detail_incidentImage);
                            
                            // Make image clickable to view full screen
                            detail_incidentImage.setOnClickListener(v -> {
                                Intent intent = new Intent(Intent.ACTION_VIEW);
                                intent.setDataAndType(Uri.parse(imageUrl), "image/*");
                                try {
                                    startActivity(intent);
                                } catch (Exception e) {
                                    // Fallback: open in browser
                                    Intent browserIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(imageUrl));
                                    startActivity(browserIntent);
                                }
                            });
                        } else {
                            detail_incidentImage.setImageResource(R.drawable.placeholder_image);
                        }
                        
                        // Load static map image - first try to get officer location
                        if (incidentLatitude != null && incidentLongitude != null) {
                            // Request location permission and get officer location
                            requestOfficerLocation();
                        }
                        
                        // Populate Status Timeline
                        incidentFirstResponseAt = incident.getFirstResponseAt();
                        updateStatusTimeline(status, createdAt, incident.getFirstResponseAt(), incident.getResolvedAt());
                        
                        // Control Arrived button based on status
                        updateMarkArrivedButton(status);
                        
                        // Control Accomplish Report button based on status
                        updateAccomplishReportButton(status);

                        incidentsRepository.loadMyStationAssignmentAsync(incidentKey, assignment -> {
                            if (isFinishing() || !requestedIncident.equals(incidentKey)) return Unit.INSTANCE;
                            documentationAgency = assignment != null ? assignment.getAgencyType() : null;
                            myAssignment = assignment;
                            myAssignmentCompleted = assignment != null && assignment.getCompletedOfficerIds().contains(currentUserId);
                            if (assignment != null) {
                                String unitLabel = assignment.unitLabel();
                                String roleLabel = "lead".equals(assignment.getRole()) ? "Primary response" : "Supporting response";
                                String teamHeader = (unitLabel != null && !unitLabel.isEmpty())
                                        ? unitLabel + " · " + roleLabel
                                        : "Your station team · " + roleLabel;
                                detail_responseResources.setText(teamHeader + "\n"
                                        + assignment.getAssignedOfficerIds().size() + (assignment.getAssignedOfficerIds().size() == 1 ? " responder • " : " responders • ")
                                        + assignment.getAssignedResourceIds().size() + " resources • Station #" + assignment.getStationId());
                            }
                            updateAccomplishReportButton(status);
                            updateMarkArrivedButton(status);
                            refreshLeadControls();
                            return Unit.INSTANCE;
                        }, error -> {
                            Toast.makeText(this, "Unable to load your team. Reopen this incident to retry.", Toast.LENGTH_LONG).show();
                            return Unit.INSTANCE;
                        });

                    } else {
                        Toast.makeText(ResponderDetailActivity.this, "Incident data not found.", Toast.LENGTH_SHORT).show();
                    }
                    return Unit.INSTANCE;
                },
                throwable -> {
                    Log.e(TAG, "Failed to load details: " + throwable.getMessage());
                    return Unit.INSTANCE;
                }
        );
    }

    private void acceptAssignment() {
        btnAcceptAssignment.setEnabled(false);
        incidentsRepository.acknowledgeAssignmentAsync(incidentKey, receipt -> {
            if (isFinishing() || isDestroyed()) return Unit.INSTANCE;
            btnAcceptAssignment.setText("Assignment accepted");
            Toast.makeText(this, "Assignment accepted. You can view incident updates here.", Toast.LENGTH_SHORT).show();
            refreshLeadControls();
            return Unit.INSTANCE;
        }, error -> {
            if (isFinishing() || isDestroyed()) return Unit.INSTANCE;
            btnAcceptAssignment.setEnabled(true);
            Toast.makeText(this, "Assignment was not accepted. Check your connection and retry.", Toast.LENGTH_LONG).show();
            return Unit.INSTANCE;
        });
    }

    private void refreshLeadControls() {
        if (reportPermissionsRepository == null || incidentKey == null) return;
        reportPermissionsRepository.loadFieldReportSubmissionPermissionAsync(incidentKey, permission -> {
            if (isFinishing() || isDestroyed()) return Unit.INSTANCE;
            currentPermissions = permission;
            applyLeadControls();
            return Unit.INSTANCE;
        }, error -> {
            currentPermissions = null;
            applyLeadControls();
            return Unit.INSTANCE;
        });
    }

    private void applyLeadControls() {
        if (isFinishing() || isDestroyed()) return;
        // Station assignment already routes the incident to this response team.
        // Do not require a second acknowledgement before the lead can act.
        btnAcceptAssignment.setVisibility(View.GONE);
        boolean isLead = currentPermissions != null && currentPermissions.isLead();
        boolean member = currentPermissions != null && currentPermissions.getLeadOfficerId() != null;
        detailLeadBadge.setVisibility(member ? View.VISIBLE : View.GONE);
        String unitLabel = myAssignment != null ? myAssignment.unitLabel() : null;
        String roleText = isLead ? (currentPermissions.isIncidentLead() ? "Incident lead · You" : "Station lead · You") : "Team member · You";
        String role = (unitLabel != null && !unitLabel.isEmpty()) ? unitLabel + " · " + roleText : roleText;
        com.example.iresponderapp.util.ResponderUi.badge(detailLeadBadge,role,
            isLead ? android.graphics.Color.rgb(29,78,216) : android.graphics.Color.rgb(15,118,110),
            isLead ? android.graphics.Color.rgb(219,234,254) : android.graphics.Color.rgb(204,251,241));
        detailLeadAccessHint.setVisibility(currentPermissions != null && !isLead ? View.VISIBLE : View.GONE);
        boolean canBackup = currentPermissions != null && currentPermissions.backupAllowed();
        btnNotifyBackup.setVisibility(canBackup ? View.VISIBLE : View.GONE);
        btnNotifyBackup.setEnabled(canBackup);
        updateMarkArrivedButton(currentIncidentStatus);
        updateAccomplishReportButton(currentIncidentStatus);
    }

    private void withLeadAccess(boolean editing, Runnable allowed) {
        reportPermissionsRepository.loadFieldReportSubmissionPermissionAsync(incidentKey, permission -> {
            if (isFinishing() || isDestroyed()) return Unit.INSTANCE;
            currentPermissions = permission;
            applyLeadControls();
            if (editing ? permission.editingAllowed() : permission.progressAllowed()) allowed.run();
            else Toast.makeText(this, "Only the assigned lead responder can update progress or work on the field report. You can view updates and use team chat.", Toast.LENGTH_LONG).show();
            return Unit.INSTANCE;
        }, error -> {
            currentPermissions = null; applyLeadControls();
            Toast.makeText(this, "Connect to verify your assignment before making changes.", Toast.LENGTH_LONG).show();
            return Unit.INSTANCE;
        });
    }

    private void handleMarkArrived() { withLeadAccess(false, this::markArrivedAfterLeadCheck); }

    private void startSharingArrivalEta() {
        if (incidentKey == null || incidentLatitude == null || incidentLongitude == null ||
            myAssignment == null || !myAssignment.canMarkArrived(currentIncidentStatus, currentUserId)) return;

        if (ActivityCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            shareEtaAfterPermission = true;
            locationPermissionLauncher.launch(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION});
            return;
        }
        if ("router.project-osrm.org".equals(Uri.parse(BuildConfig.ETA_OSRM_URL).getHost())) {
            new AlertDialog.Builder(this)
                .setTitle("Share a test trip ETA")
                .setMessage("Use simulated incidents with this demo build. The public routing service receives and logs both locations. Routing by OSRM. Map data © OpenStreetMap contributors.")
                .setNegativeButton("Cancel", null)
                .setNeutralButton("Fix the map", (dialog, which) ->
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://www.openstreetmap.org/fixthemap"))))
                .setPositiveButton("Start test trip", (dialog, which) -> beginEtaSharing())
                .show();
            return;
        }
        beginEtaSharing();
    }

    private void beginEtaSharing() {
        try {
            if (ArrivalEtaService.start(this, incidentKey, incidentLatitude, incidentLongitude)) {
                btnShareArrivalEta.setText("Stop sharing arrival estimate");
            } else {
                Toast.makeText(this, "Stop the current ETA sharing session before starting another.", Toast.LENGTH_LONG).show();
            }
        } catch (IllegalStateException | SecurityException error) {
            Toast.makeText(this, "Could not start location sharing. Open this report and try again.", Toast.LENGTH_LONG).show();
        }
    }

    private void markArrivedAfterLeadCheck() {
        if (incidentKey == null) {
            Toast.makeText(this, "Incident key missing.", Toast.LENGTH_SHORT).show();
            return;
        }
        if (incidentLatitude == null || incidentLongitude == null) {
            Toast.makeText(this, "Incident coordinates are unavailable.", Toast.LENGTH_SHORT).show();
            return;
        }

        if (ActivityCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED
                && ActivityCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            Toast.makeText(this, "Location permission is required to mark arrival.", Toast.LENGTH_SHORT).show();
            locationPermissionLauncher.launch(new String[]{
                    Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION
            });
            return;
        }

        btnMarkArrived.setEnabled(false);
        btnMarkArrived.setText("CHECKING LOCATION...");

        CancellationTokenSource cancellationTokenSource = new CancellationTokenSource();
        fusedLocationClient.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, cancellationTokenSource.getToken())
                .addOnSuccessListener(this, location -> {
                    if (location == null) {
                        resetArrivedButton();
                        Toast.makeText(this, "Unable to get current location. Try again.", Toast.LENGTH_SHORT).show();
                        return;
                    }

                    float distanceMeters = location.distanceTo(createIncidentLocation());
                    if (distanceMeters > ARRIVAL_THRESHOLD_METERS) {
                        resetArrivedButton();
                        Toast.makeText(this, String.format(java.util.Locale.US,
                                "You are %.1f meters away. Move within %.0f meters to mark arrived.",
                                distanceMeters, ARRIVAL_THRESHOLD_METERS), Toast.LENGTH_LONG).show();
                        return;
                    }

                    btnMarkArrived.setText("MARKING ARRIVED...");
                    incidentsRepository.markArrivedAsync(
                            incidentKey,
                            location.getLatitude(),
                            location.getLongitude(),
                            ARRIVAL_THRESHOLD_METERS,
                            unit -> {
                                if (isFinishing() || isDestroyed()) return Unit.INSTANCE;
                                ArrivalEtaService.stop(this, incidentKey);
                                Toast.makeText(this, "Arrival confirmed. Incident is now In Progress.", Toast.LENGTH_SHORT).show();
                                resetArrivedButton();
                                loadIncidentDetails();
                                return Unit.INSTANCE;
                            },
                            throwable -> {
                                if (isFinishing() || isDestroyed()) return Unit.INSTANCE;
                                Log.e(TAG, "Failed to mark arrived", throwable);
                                resetArrivedButton();
                                Toast.makeText(this, "Failed to mark arrival: " + throwable.getMessage(), Toast.LENGTH_LONG).show();
                                return Unit.INSTANCE;
                            }
                    );
                })
                .addOnFailureListener(this, e -> {
                    Log.e(TAG, "Failed to get current location for arrival", e);
                    resetArrivedButton();
                    Toast.makeText(this, "Location fetch failed. Please retry.", Toast.LENGTH_SHORT).show();
                });
    }

    private Location createIncidentLocation() {
        Location incidentLocation = new Location("incident");
        incidentLocation.setLatitude(incidentLatitude != null ? incidentLatitude : 0d);
        incidentLocation.setLongitude(incidentLongitude != null ? incidentLongitude : 0d);
        return incidentLocation;
    }

    private void resetArrivedButton() {
        btnMarkArrived.setText("Mark team arrived");
        refreshLeadControls();
    }

    private void launchAgencyForm() {
        withLeadAccess(true, this::launchLeadAgencyForm);
    }

    private void launchLeadAgencyForm() {
        if (myAssignment == null || !myAssignment.canDocument(currentIncidentStatus, currentUserId)) {
            Toast.makeText(this, "Mark yourself as arrived before completing your report.", Toast.LENGTH_LONG).show();
            return;
        }
        if (documentationAgency == null || documentationAgency.isEmpty()) {
            Toast.makeText(this, "Your participating team could not be loaded. Reopen this incident to retry.", Toast.LENGTH_SHORT).show();
            return;
        }

        Class<?> formActivity;

        // Documentation belongs to this responder's participating station.
        String agencyTypeLower = documentationAgency.toLowerCase(java.util.Locale.US);
        if ("general".equals(myAssignment.getReportTemplate())) {
            formActivity = GeneralReportFormActivity.class;
        } else if (agencyTypeLower.equals("pnp") || agencyTypeLower.equals("crime")) {
            formActivity = PnpReportFormActivity.class;
        } else if (agencyTypeLower.equals("bfp") || agencyTypeLower.equals("fire")) {
            formActivity = BfpReportFormActivity.class;
        } else if (agencyTypeLower.equals("mdrrmo") || agencyTypeLower.equals("pdrrmo") ||
                   agencyTypeLower.equals("medical emergency") || agencyTypeLower.equals("disaster")) {
            // Show dialog to choose between Medical/Rescue or Disaster report
            showMdrrmoReportTypeDialog();
            return;
        } else {
            formActivity = GeneralReportFormActivity.class;
        }

        Intent intent = new Intent(this, formActivity);
        putCommonFormExtras(intent);
        startActivity(intent);
    }

    private void putCommonFormExtras(Intent intent) {
        intent.putExtra("INCIDENT_KEY", incidentKey);
        intent.putExtra("INCIDENT_AGENCY", documentationAgency);
        intent.putExtra("INCIDENT_CODE", incidentCode);
        intent.putExtra("INCIDENT_TYPE", documentationAgency != null ? documentationAgency.toUpperCase(java.util.Locale.US) : "N/A");
        intent.putExtra("INCIDENT_REPORTER", incidentReporterName);
        intent.putExtra("INCIDENT_ADDRESS", incidentAddress);
        intent.putExtra("INCIDENT_DESCRIPTION", incidentDescription);
        intent.putExtra("INCIDENT_CREATED_AT", incidentCreatedAt);
        if (incidentFirstResponseAt != null && !incidentFirstResponseAt.isEmpty()) {
            intent.putExtra("INCIDENT_ARRIVED_AT", incidentFirstResponseAt);
        }
        if (myAssignment != null) {
            String dispatched = myAssignment.getDispatchedAt() != null && !myAssignment.getDispatchedAt().isEmpty()
                    ? myAssignment.getDispatchedAt()
                    : myAssignment.getCreatedAt();
            if (dispatched != null && !dispatched.isEmpty()) {
                intent.putExtra("INCIDENT_DISPATCHED_AT", dispatched);
            }
            String unitLabel = myAssignment.unitLabel();
            if (unitLabel != null && !unitLabel.isEmpty()) {
                intent.putExtra("INCIDENT_UNIT_LABEL", unitLabel);
            }
        }
        intent.putExtra("INCIDENT_CASUALTIES_CATEGORY", incidentCasualtiesCategory);
        if (incidentCasualtiesCount != null) {
            intent.putExtra("INCIDENT_CASUALTIES_COUNT", incidentCasualtiesCount);
        }
    }

    private void showBackupRequestDialog() {
        reportPermissionsRepository.loadFieldReportSubmissionPermissionAsync(incidentKey, permission -> {
            if (isFinishing() || isDestroyed()) return Unit.INSTANCE;
            currentPermissions = permission; applyLeadControls();
            if (permission.backupAllowed()) openLeadBackupRequestDialog();
            else Toast.makeText(this, "The primary incident lead requests backup. Coordinate with them in team chat.", Toast.LENGTH_LONG).show();
            return Unit.INSTANCE;
        }, error -> { Toast.makeText(this, "Connect to verify backup request access.", Toast.LENGTH_LONG).show(); return Unit.INSTANCE; });
    }

    private void openLeadBackupRequestDialog() {
        if (notificationsRepository == null || incidentKey == null) {
            Toast.makeText(this, "Unable to request backup right now.", Toast.LENGTH_SHORT).show();
            return;
        }

        View dialogView = LayoutInflater.from(this).inflate(R.layout.dialog_notify_backup, null);
        TextView incidentCodeView = dialogView.findViewById(R.id.dialog_incident_code);
        TextView incidentTypeView = dialogView.findViewById(R.id.dialog_incident_type);
        RadioGroup agencyGroup = dialogView.findViewById(R.id.rg_backup_agency);
        EditText reasonInput = dialogView.findViewById(R.id.et_backup_reason);
        Button sendButton = dialogView.findViewById(R.id.btn_send_backup);
        Button cancelButton = dialogView.findViewById(R.id.btn_cancel_backup);

        String displayCode = (incidentCode != null && !incidentCode.isEmpty()) ? incidentCode : "#" + incidentKey.substring(0, 8).toUpperCase();
        String displayType = (incidentTypeStr != null && !incidentTypeStr.isEmpty()) ? incidentTypeStr.toUpperCase() : "UNKNOWN";
        incidentCodeView.setText("Incident " + displayCode);
        incidentTypeView.setText("Type: " + displayType);

        if (agencyGroup != null) {
            if ("bfp".equalsIgnoreCase(documentationAgency) || "fire".equalsIgnoreCase(incidentTypeStr)) {
                agencyGroup.check(R.id.rb_backup_bfp);
            } else {
                agencyGroup.check(R.id.rb_backup_any);
            }
        }

        AlertDialog dialog = new AlertDialog.Builder(this)
            .setView(dialogView)
            .setCancelable(true)
            .create();

        final String backupRequestKey = java.util.UUID.randomUUID().toString();
        cancelButton.setOnClickListener(v -> dialog.dismiss());
        sendButton.setOnClickListener(v -> {
            sendButton.setEnabled(false);

            String location = (incidentAddress != null && !incidentAddress.isEmpty())
                ? incidentAddress
                : (detail_address_full.getText() != null ? detail_address_full.getText().toString() : "Unknown location");

            String coordinates = (incidentLatitude != null && incidentLongitude != null)
                ? String.format(java.util.Locale.US, "%.6f, %.6f", incidentLatitude, incidentLongitude)
                : "N/A";

            String requestedAgency = null;
            int checkedId = agencyGroup != null ? agencyGroup.getCheckedRadioButtonId() : View.NO_ID;
            if (checkedId == R.id.rb_backup_bfp) {
                requestedAgency = "bfp";
            } else if (checkedId == R.id.rb_backup_pnp) {
                requestedAgency = "pnp";
            } else if (checkedId == R.id.rb_backup_mdrrmo) {
                requestedAgency = "mdrrmo";
            }
            String reasonText = reasonInput != null && reasonInput.getText() != null
                ? reasonInput.getText().toString().trim()
                : "";
            if (reasonText.isEmpty() && "bfp".equals(requestedAgency)) {
                reasonText = "Another fire truck / engine requested";
            }

            notificationsRepository.createBackupRequestNotificationAsync(
                incidentKey,
                displayCode,
                displayType,
                location,
                coordinates,
                backupRequestKey,
                unit -> {
                    if (isFinishing() || isDestroyed()) return Unit.INSTANCE;
                    Toast.makeText(this, "Backup request is in the dispatcher queue. Dispatch staff will assign support.", Toast.LENGTH_SHORT).show();
                    if (dialog.isShowing()) dialog.dismiss();
                    return Unit.INSTANCE;
                },
                error -> {
                    if (isFinishing() || isDestroyed()) return Unit.INSTANCE;
                    Log.e(TAG, "Failed to request backup: " + error.getMessage(), error);
                    Toast.makeText(this, error.getMessage() != null ? error.getMessage() : "Failed to request backup.", Toast.LENGTH_LONG).show();
                    sendButton.setEnabled(true);
                    return Unit.INSTANCE;
                },
                requestedAgency,
                reasonText.isEmpty() ? null : reasonText
            );
        });

        dialog.show();
    }

    private void showMdrrmoReportTypeDialog() {
        // Create a dialog to choose between Medical/Rescue or Disaster report
        AlertDialog.Builder builder = new AlertDialog.Builder(this);
        builder.setTitle("Choose Report Type");
        builder.setMessage("Please select the type of report you want to submit:");
        builder.setPositiveButton("Medical/Rescue", (dialog, id) -> {
            Intent intent = new Intent(this, MdrrmoReportFormActivity.class);
            putCommonFormExtras(intent);
            startActivity(intent);
        });
        builder.setNegativeButton("Disaster", (dialog, id) -> {
            Intent intent = new Intent(this, MdrrmoDisasterReportFormActivity.class);
            putCommonFormExtras(intent);
            startActivity(intent);
        });
        builder.show();
    }

    // --- Utility Methods ---
    private double convertDMSToDecimal(String dms) {
        if (dms == null || dms.isEmpty()) return 0.0;
        try {
            String cleanedDMS = dms.replaceAll("[^0-9\\.]", " ").trim();
            String[] parts = cleanedDMS.split("\\s+");
            if (parts.length >= 3) {
                double degrees = Double.parseDouble(parts[0]);
                double minutes = Double.parseDouble(parts[1]);
                double seconds = Double.parseDouble(parts[2]);
                return degrees + (minutes / 60.0) + (seconds / 3600.0);
            }
        } catch (Exception e) {
            Log.e(TAG, "DMS conversion failed for: " + dms, e);
        }
        return 0.0;
    }

    private void openMap(double lat, double lon) {
        // Open Google Maps with navigation directions from current location to incident
        String navigationUri = "google.navigation:q=" + lat + "," + lon + "&mode=d";
        Intent navigationIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(navigationUri));
        navigationIntent.setPackage("com.google.android.apps.maps");
        
        if (navigationIntent.resolveActivity(getPackageManager()) != null) {
            startActivity(navigationIntent);
        } else {
            // Fallback to regular map view
            String uri = "geo:" + lat + "," + lon + "?z=15&q=" + lat + "," + lon + "(Incident Location)";
            Intent mapIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(uri));
            if (mapIntent.resolveActivity(getPackageManager()) != null) {
                startActivity(mapIntent);
            } else {
                Toast.makeText(this, "Google Maps is not installed.", Toast.LENGTH_LONG).show();
                String genericUrl = "http://maps.google.com/maps?daddr=" + lat + "," + lon;
                Intent browserIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(genericUrl));
                startActivity(browserIntent);
            }
        }
    }

    private void updateStatusTimeline(String status, String createdAt, String firstResponseAt, String resolvedAt) {
        timeline_created_date.setText(formatTimelineDate(createdAt, "Time not recorded"));
        timeline_assigned_row.setVisibility(View.GONE);
        timeline_inprogress_row.setVisibility(View.GONE);
        timeline_resolved_row.setVisibility(View.GONE);
        final String requestedIncident = incidentKey;
        notificationsRepository.loadIncidentActivityAsync(requestedIncident, activity -> {
            if (isFinishing() || !requestedIncident.equals(incidentKey)) return Unit.INSTANCE;
            LinearLayout container = findViewById(R.id.timeline_activity_rows);
            container.removeAllViews();
            java.util.List<String[]> rows = new java.util.ArrayList<>();
            for (com.example.iresponderapp.supabase.MobileStatusHistory h : activity.getHistory()) {
                if (h.getStatus().equals("pending") || h.getStatus().equals("ai_routing")) continue;
                rows.add(new String[]{h.getChangedAt(), IncidentStatusFormatter.label(h.getStatus()) + " · " + h.getActorLabel()
                    + (h.getNotes() == null ? "" : "\n" + h.getNotes())});
            }
            for (com.example.iresponderapp.supabase.MobileIncidentUpdate u : activity.getUpdates()) {
                rows.add(new String[]{u.getCreatedAt(), "Report update\n" + u.getUpdateText()});
            }
            rows.sort(java.util.Comparator.comparingLong(row -> parseActivityTime(row[0])));
            for (String[] row : rows) {
                TextView view = new TextView(this);
                view.setText(com.example.iresponderapp.supabase.AdminDisplayNames.format(row[1]) + "\n" + formatTimelineDate(row[0], "Time not recorded"));
                view.setTextColor(android.graphics.Color.parseColor("#334155"));
                view.setTextSize(14);
                int padding = (int) (12 * getResources().getDisplayMetrics().density);
                view.setPadding(padding, padding, padding, padding);
                container.addView(view);
            }
            return Unit.INSTANCE;
        }, error -> {
            if (!isFinishing() && requestedIncident.equals(incidentKey)) {
                LinearLayout container = findViewById(R.id.timeline_activity_rows);
                container.removeAllViews();
                TextView message = new TextView(this);
                message.setText("Could not load recorded activity. Reopen this screen to retry.");
                container.addView(message);
            }
            return Unit.INSTANCE;
        });
    }

    private long parseActivityTime(String timestamp) {
        if (timestamp == null) return 0;
        try {
            String normalized = timestamp.replaceAll("(\\.\\d{3})\\d+", "$1").replace("Z", "+0000")
                .replaceAll("([+-]\\d{2}):(\\d{2})$", "$1$2");
            String pattern = normalized.contains(".") ? "yyyy-MM-dd'T'HH:mm:ss.SSSZ" : "yyyy-MM-dd'T'HH:mm:ssZ";
            java.text.SimpleDateFormat parser = new java.text.SimpleDateFormat(pattern, java.util.Locale.US);
            parser.setLenient(false);
            return parser.parse(normalized).getTime();
        } catch (Exception ignored) { return 0; }
    }

    private String formatTimelineDate(String timestamp, String fallback) {
        long time = parseActivityTime(timestamp);
        if (time == 0) return fallback;
        java.text.SimpleDateFormat display = new java.text.SimpleDateFormat("MMM d, yyyy 'at' h:mm a", java.util.Locale.US);
        display.setTimeZone(java.util.TimeZone.getTimeZone("Asia/Manila"));
        return display.format(new java.util.Date(time));
    }

    private void consumeNotification() {
        String notificationId = getIntent().getStringExtra("notification_id");
        if (notificationId == null) return;
        try {
            notificationsRepository.markAsReadAsync(Long.parseLong(notificationId), unit -> {
                getIntent().removeExtra("notification_id");
                ((IreportApp) getApplication()).getNotificationsRealtimeManager().refreshUnreadCount();
                return Unit.INSTANCE;
            }, error -> Unit.INSTANCE);
        } catch (NumberFormatException ignored) { }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        incidentKey = intent.getStringExtra("INCIDENT_KEY");
        myAssignment = null;
        documentationAgency = null;
        currentIncidentStatus = null;
        btnMarkArrived.setEnabled(false);
        btnAccomplishReport.setEnabled(false);
        btnNotifyBackup.setEnabled(false);
        if (incidentKey != null) loadIncidentDetails();
        consumeNotification();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (notificationsRepository != null && incidentKey != null) {
            ((IreportApp) getApplication()).ensureAuthReadyAsync(uid -> {
                if (isFinishing() || isDestroyed()) return Unit.INSTANCE;
                if (uid != null && !uid.isEmpty()) {
                    currentUserId = uid;
                }
                loadIncidentDetails();
                consumeNotification();
                return Unit.INSTANCE;
            });
        }
    }

    private void updateAccomplishReportButton(String status) {
        if (currentPermissions != null && currentPermissions.isLead() && myAssignmentCompleted) {
            btnAccomplishReport.setVisibility(View.VISIBLE);
            btnAccomplishReport.setEnabled(false);
            btnAccomplishReport.setText("Team report submitted");
            return;
        }
        if (currentPermissions == null || !currentPermissions.editingAllowed()) {
            btnAccomplishReport.setEnabled(false);
            btnAccomplishReport.setVisibility(View.GONE);
            return;
        }
        if (status == null) {
            btnAccomplishReport.setEnabled(false);
            btnAccomplishReport.setVisibility(View.VISIBLE);
            btnAccomplishReport.setText("REPORT UNAVAILABLE");
            return;
        }

        String statusLower = status.toLowerCase();

        if (statusLower.equals("closed")) {
            btnAccomplishReport.setEnabled(false);
            btnAccomplishReport.setVisibility(View.GONE);
            Log.d(TAG, "Accomplish Report button hidden - incident status: " + status);
            return;
        }

        if (documentationAgency == null || documentationAgency.isEmpty()) {
            btnAccomplishReport.setEnabled(false);
            btnAccomplishReport.setVisibility(View.VISIBLE);
            btnAccomplishReport.setText("TEAM NOT LOADED");
            return;
        }

        boolean canDocument = myAssignment != null && myAssignment.canDocument(status, currentUserId);
        if (!canDocument && !myAssignmentCompleted) {
            // Arrival has its own GPS action above. Hide the report action until
            // arrival is confirmed instead of showing a second "arrived" button.
            btnAccomplishReport.setVisibility(View.GONE);
            btnAccomplishReport.setEnabled(false);
            return;
        }
        btnAccomplishReport.setVisibility(View.VISIBLE);
        btnAccomplishReport.setEnabled(canDocument && !myAssignmentCompleted);
        btnAccomplishReport.setText(myAssignmentCompleted ? "CONTRIBUTION SUBMITTED" : "Write team report");
    }

    private void updateMarkArrivedButton(String status) {
        btnShareArrivalEta.setVisibility(View.GONE);
        if (currentPermissions == null || !currentPermissions.progressAllowed()) {
            btnMarkArrived.setVisibility(View.GONE);
            return;
        }
        if (status == null) {
            btnMarkArrived.setVisibility(View.GONE);
            return;
        }

        boolean shouldShow = myAssignment != null && myAssignment.canMarkArrived(status, currentUserId);
        if (incidentLatitude == null || incidentLongitude == null) {
            shouldShow = false;
        }

        btnMarkArrived.setVisibility(shouldShow ? View.VISIBLE : View.GONE);
        btnMarkArrived.setEnabled(shouldShow);
        if (shouldShow) {
            btnMarkArrived.setText("Mark team arrived");
            if ("lead".equals(myAssignment.getRole())) {
                btnShareArrivalEta.setVisibility(View.VISIBLE);
                btnShareArrivalEta.setText(ArrivalEtaService.isSharing(incidentKey)
                    ? "Stop sharing arrival estimate" : "Share live arrival estimate");
            }
        }
    }

    private void requestOfficerLocation() {
        if (ActivityCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ActivityCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
            getOfficerLocationAndUpdateMap();
        } else {
            locationPermissionLauncher.launch(new String[]{
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            });
            loadMapWithMarkers(null, null);
        }
    }

    private void getOfficerLocationAndUpdateMap() {
        if (ActivityCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED &&
            ActivityCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            loadMapWithMarkers(null, null);
            return;
        }

        CancellationTokenSource cancellationTokenSource = new CancellationTokenSource();
        fusedLocationClient.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, cancellationTokenSource.getToken())
            .addOnSuccessListener(this, location -> {
                if (location != null) {
                    officerLatitude = location.getLatitude();
                    officerLongitude = location.getLongitude();
                    loadMapWithMarkers(officerLatitude, officerLongitude);
                } else {
                    Log.w(TAG, "Officer location is null");
                    loadMapWithMarkers(null, null);
                }
            })
            .addOnFailureListener(this, e -> {
                Log.e(TAG, "Failed to get officer location: " + e.getMessage());
                loadMapWithMarkers(null, null);
            });
    }

    private void loadMapWithMarkers(Double officerLat, Double officerLon) {
        if (incidentLatitude == null || incidentLongitude == null) return;

        if (officerLat != null && officerLon != null) {
            fetchRouteAndDisplayMap(officerLat, officerLon);
        } else {
            displayStaticMap(null, null, null, null);
        }
    }

    private void fetchRouteAndDisplayMap(Double officerLat, Double officerLon) {
        final String requestedIncident = incidentKey;
        double destinationLat = incidentLatitude;
        double destinationLng = incidentLongitude;
        new Thread(() -> {
            try {
                DrivingRoute route = DrivingRoute.load(officerLat, officerLon, destinationLat, destinationLng);
                if (route != null) {
                    runOnUiThread(() -> {
                        if (isFinishing() || isDestroyed() || !requestedIncident.equals(incidentKey)) return;
                        detail_location_context.setText("Distance: " + route.getDistanceText() + " (" + route.getDurationText() + ")");
                        displayStaticMap(officerLat, officerLon, route.getEncodedPolyline(), route.getDistanceText());
                    });
                    return;
                }
            } catch (Exception error) {
                Log.w(TAG, "Could not load driving route");
            }
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed() || !requestedIncident.equals(incidentKey)) return;
                displayStaticMap(officerLat, officerLon, null, null);
            });
        }).start();
    }

    private void displayStaticMap(Double officerLat, Double officerLon, String encodedPolyline, String distanceText) {
        detail_mapImage.setVisibility(View.VISIBLE);
        String googleMapsApiKey = BuildConfig.GOOGLE_MAPS_API_KEY;
        StringBuilder urlBuilder = new StringBuilder();
        urlBuilder.append("https://maps.googleapis.com/maps/api/staticmap?");

        if (officerLat != null && officerLon != null) {
            double distance = calculateDistance(incidentLatitude, incidentLongitude, officerLat, officerLon);
            int zoom = calculateZoomLevel(distance);
            double centerLat = (incidentLatitude + officerLat) / 2;
            double centerLon = (incidentLongitude + officerLon) / 2;

            urlBuilder.append(String.format(java.util.Locale.US, "center=%f,%f&zoom=%d&size=600x300&maptype=roadmap",
                centerLat, centerLon, zoom));
            urlBuilder.append(String.format(java.util.Locale.US, "&markers=color:red|label:I|%f,%f",
                incidentLatitude, incidentLongitude));
            urlBuilder.append(String.format(java.util.Locale.US, "&markers=color:blue|label:O|%f,%f",
                officerLat, officerLon));

            if (encodedPolyline != null && !encodedPolyline.isEmpty()) {
                try {
                    String encodedPath = java.net.URLEncoder.encode(encodedPolyline, "UTF-8");
                    urlBuilder.append("&path=color:0x4285F4|weight:4|enc:").append(encodedPath);
                } catch (Exception e) {
                    urlBuilder.append(String.format(java.util.Locale.US, "&path=color:0x4285F480|weight:3|%f,%f|%f,%f",
                        officerLat, officerLon, incidentLatitude, incidentLongitude));
                }
            } else {
                urlBuilder.append(String.format(java.util.Locale.US, "&path=color:0x4285F480|weight:3|%f,%f|%f,%f",
                    officerLat, officerLon, incidentLatitude, incidentLongitude));
            }

            if (distanceText == null) {
                String distText = distance < 1 ?
                    String.format(java.util.Locale.US, "%.0f meters away", distance * 1000) :
                    String.format(java.util.Locale.US, "%.1f km away", distance);
                detail_location_context.setText("Distance: " + distText);
            }
        } else {
            urlBuilder.append(String.format(java.util.Locale.US, "center=%f,%f&zoom=15&size=600x300&maptype=roadmap",
                incidentLatitude, incidentLongitude));
            urlBuilder.append(String.format(java.util.Locale.US, "&markers=color:red|%f,%f",
                incidentLatitude, incidentLongitude));
        }

        urlBuilder.append("&key=").append(googleMapsApiKey);
        String staticMapUrl = urlBuilder.toString();
        // Map URLs contain the API credential; never log them.

        Picasso.get()
            .load(staticMapUrl)
            .placeholder(R.drawable.placeholder_image)
            .error(R.drawable.placeholder_image)
            .into(detail_mapImage, new com.squareup.picasso.Callback() {
                @Override
                public void onSuccess() {
                    Log.d(TAG, "Map image loaded successfully");
                }
                @Override
                public void onError(Exception e) {
                    detail_mapImage.setVisibility(View.GONE);
                    detail_location_context.setText("Map preview unavailable. Tap Open in Google Maps for navigation.");
                    Log.w(TAG, "Map preview unavailable");
                }
            });
    }

    private double calculateDistance(double lat1, double lon1, double lat2, double lon2) {
        double R = 6371;
        double dLat = Math.toRadians(lat2 - lat1);
        double dLon = Math.toRadians(lon2 - lon1);
        double a = Math.sin(dLat/2) * Math.sin(dLat/2) +
                   Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2)) *
                   Math.sin(dLon/2) * Math.sin(dLon/2);
        double c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
        return R * c;
    }

    private int calculateZoomLevel(double distanceKm) {
        if (distanceKm < 0.5) return 16;
        if (distanceKm < 1) return 15;
        if (distanceKm < 2) return 14;
        if (distanceKm < 5) return 13;
        if (distanceKm < 10) return 12;
        if (distanceKm < 20) return 11;
        return 10;
    }
}
