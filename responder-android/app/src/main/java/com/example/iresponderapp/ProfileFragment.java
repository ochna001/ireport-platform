package com.example.iresponderapp;

import android.content.Intent;
import android.os.Bundle;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.widget.SwitchCompat;
import androidx.fragment.app.Fragment;
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import com.example.iresponderapp.supabase.ResponderProfile;
import com.example.iresponderapp.supabase.SupabaseAuthRepository;
import com.example.iresponderapp.supabase.SupabasePushTokenRepository;
import com.example.iresponderapp.supabase.SupabaseResponderProfileRepository;
import com.example.iresponderapp.util.PreferencesManager;
import com.google.firebase.messaging.FirebaseMessaging;

import kotlin.Unit;

public class ProfileFragment extends Fragment {

    private TextView profileFullName, profileEmail, profileAgency, profileLocation, profileRole, profilePhone;
    private Button btnEditProfile, btnSignOut;
    private LinearLayout loadingContainer;
    private SwitchCompat switchPushNotifications;
    private SwipeRefreshLayout profileRefresh;
    private int profileRequest;
    private int pendingProfileDetails;
    private boolean showingProfile;

    private SupabaseAuthRepository authRepository;
    private SupabaseResponderProfileRepository profileRepository;
    private SupabasePushTokenRepository pushTokenRepository;
    private PreferencesManager preferencesManager;

    public ProfileFragment() {
        // Required empty public constructor
    }

    @Override
    public View onCreateView(LayoutInflater inflater, ViewGroup container, Bundle savedInstanceState) {
        View view = inflater.inflate(R.layout.fragment_profile, container, false);

        // 1. Initialize Supabase repositories
        IreportApp app = (IreportApp) requireActivity().getApplication();
        authRepository = (SupabaseAuthRepository) app.getAuthRepository();
        profileRepository = (SupabaseResponderProfileRepository) app.getResponderProfileRepository();
        pushTokenRepository = app.getPushTokenRepository();
        preferencesManager = new PreferencesManager(requireContext());

        // 2. Initialize Views
        profileFullName = view.findViewById(R.id.profileFullName);
        profileEmail = view.findViewById(R.id.profileEmail);
        profileAgency = view.findViewById(R.id.profileAgency);
        profileLocation = view.findViewById(R.id.profileLocation);
        profileRole = view.findViewById(R.id.profileRole);
        profilePhone = view.findViewById(R.id.profilePhone);
        btnEditProfile = view.findViewById(R.id.btnEditProfile);
        btnSignOut = view.findViewById(R.id.btnSignOut);
        loadingContainer = view.findViewById(R.id.loadingContainer);
        switchPushNotifications = view.findViewById(R.id.switchPushNotifications);

        profileRefresh = view.findViewById(R.id.profileRefresh);
        profileRefresh.setColorSchemeResources(R.color.colorPrimary);
        profileRefresh.setOnRefreshListener(this::loadResponderProfile);
        setupListeners();
        setupPushNotificationsToggle();

        return view;
    }

    private void loadResponderProfile() {
        if (profileRefresh == null) return;
        int request = ++profileRequest;
        loadingContainer.setVisibility(
                !showingProfile && !profileRefresh.isRefreshing() ? View.VISIBLE : View.GONE);
        profileRepository.loadCurrentProfileAsync(
                profile -> {
                    if (isCurrentProfileRequest(request)) showProfile(profile, request);
                    return Unit.INSTANCE;
                },
                error -> {
                    if (isCurrentProfileRequest(request)) {
                        if (!showingProfile) profileFullName.setText(R.string.responder_profile_unavailable);
                        finishProfileLoad();
                        Toast.makeText(requireContext(), R.string.responder_profile_refresh_failed, Toast.LENGTH_LONG).show();
                    }
                    return Unit.INSTANCE;
                }
        );
    }

    private void showProfile(ResponderProfile profile, int request) {
        showingProfile = profile != null;
        if (profile == null) {
            profileFullName.setText(R.string.responder_profile_not_found);
            profileEmail.setText("");
            profileRole.setText(R.string.responder_profile_no_value);
            profilePhone.setText(R.string.responder_profile_no_value);
            profileAgency.setText(R.string.responder_profile_no_value);
            profileLocation.setText(R.string.responder_profile_no_value);
            finishProfileLoad();
            return;
        }

        if (getActivity() instanceof ResponderDashboard) {
            ((ResponderDashboard) getActivity()).updateHeaderFromProfile(profile);
        }
        profileFullName.setText(profileValue(profile.getDisplayName(), R.string.responder_profile_name_missing));
        profileEmail.setText(profileValue(profile.getEmail(), R.string.responder_profile_no_value));
        profileRole.setText(profileValue(profile.getRole(), R.string.responder_profile_no_value));
        profilePhone.setText(profileValue(profile.getPhoneNumber(), R.string.responder_profile_no_value));

        Integer agencyId = profile.getAgencyId();
        Integer stationId = profile.getStationId();
        pendingProfileDetails = (agencyId == null ? 0 : 1) + (stationId == null ? 0 : 1);
        if (agencyId == null) profileAgency.setText(R.string.responder_profile_unassigned);
        if (stationId == null) profileLocation.setText(R.string.responder_profile_unassigned);
        if (pendingProfileDetails == 0) {
            finishProfileLoad();
            return;
        }

        if (agencyId != null) {
            profileRepository.loadAgencyAsync(agencyId,
                    agency -> {
                        if (isCurrentProfileRequest(request)) {
                            profileAgency.setText(agency == null
                                    ? getString(R.string.responder_profile_agency_unknown, agencyId) : agency.getShortName());
                            finishProfileDetail();
                        }
                        return Unit.INSTANCE;
                    },
                    error -> {
                        if (isCurrentProfileRequest(request)) {
                            profileAgency.setText(getString(R.string.responder_profile_agency_unknown, agencyId));
                            finishProfileDetail();
                        }
                        return Unit.INSTANCE;
                    });
        }

        if (stationId != null) {
            profileRepository.loadStationAsync(stationId,
                    station -> {
                        if (isCurrentProfileRequest(request)) {
                            profileLocation.setText(station == null
                                    ? getString(R.string.responder_profile_station_unknown, stationId) : station.getName());
                            finishProfileDetail();
                        }
                        return Unit.INSTANCE;
                    },
                    error -> {
                        if (isCurrentProfileRequest(request)) {
                            profileLocation.setText(getString(R.string.responder_profile_station_unknown, stationId));
                            finishProfileDetail();
                        }
                        return Unit.INSTANCE;
                    });
        }
    }

    private String profileValue(String value, int fallback) {
        return value == null || value.trim().isEmpty() ? getString(fallback) : value.trim();
    }

    private boolean isCurrentProfileRequest(int request) {
        return profileRefresh != null && request == profileRequest;
    }

    private void finishProfileDetail() {
        if (--pendingProfileDetails == 0) finishProfileLoad();
    }

    private void finishProfileLoad() {
        loadingContainer.setVisibility(View.GONE);
        profileRefresh.setRefreshing(false);
    }

    private void setupListeners() {
        btnSignOut.setOnClickListener(v -> {
            new AlertDialog.Builder(getContext())
                    .setTitle("Sign Out")
                    .setMessage("Are you sure you want to sign out?")
                    .setPositiveButton("Sign Out", (dialog, which) -> performSignOut())
                    .setNegativeButton("Cancel", null)
                    .show();
        });

        btnEditProfile.setOnClickListener(v -> {
            Intent intent = new Intent(getActivity(), EditProfileActivity.class);
            startActivity(intent);
        });
    }

    private void performSignOut() {
        btnSignOut.setEnabled(false);
        com.example.iresponderapp.services.ArrivalEtaService.stopAll(requireContext());
        com.example.iresponderapp.util.FieldReportSubmissionGate.clearSessionCache();
        pushTokenRepository.removeTokenByDeviceIdAsync(preferencesManager.getDeviceId(),
                unit -> {
                    completeLocalSignOut();
                    return Unit.INSTANCE;
                },
                error -> {
                    // Proceed with sign-out even offline so the user is never trapped logged in;
                    // the next account login reclaims the device push token.
                    completeLocalSignOut();
                    return Unit.INSTANCE;
                });
    }

    private void completeLocalSignOut() {
        if (!isAdded() || getActivity() == null) return;
        ((IreportApp) requireActivity().getApplication()).stopRealtimeNotifications();
        authRepository.signOutAsync(done -> {
            if (!isAdded() || getActivity() == null) return Unit.INSTANCE;
            android.app.NotificationManager manager = (android.app.NotificationManager)
                requireContext().getSystemService(android.content.Context.NOTIFICATION_SERVICE);
            if (manager != null) manager.cancelAll();
            Intent intent = new Intent(getActivity(), responderSignIn.class);
            intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
            startActivity(intent);
            return Unit.INSTANCE;
        }, error -> {
            if (!isAdded() || getContext() == null) return Unit.INSTANCE;
            btnSignOut.setEnabled(true);
            ((IreportApp) requireActivity().getApplication()).startRealtimeNotifications();
            Toast.makeText(getContext(), "Sign out failed. Please retry.", Toast.LENGTH_LONG).show();
            return Unit.INSTANCE;
        });
    }

    private boolean changingPushSetting;
    private void finishPushSetting(boolean desired, boolean success) {
        if (!isAdded()) return;
        changingPushSetting = true;
        if (success) preferencesManager.setPushNotificationsEnabled(desired);
        switchPushNotifications.setChecked(preferencesManager.isPushNotificationsEnabled());
        switchPushNotifications.setEnabled(true);
        changingPushSetting = false;
        Toast.makeText(getContext(), success ? (desired ? "Push notifications enabled" : "Push notifications disabled")
            : "Could not update notifications. Check your connection and retry.", Toast.LENGTH_LONG).show();
    }

    private void setupPushNotificationsToggle() {
        switchPushNotifications.setChecked(preferencesManager.isPushNotificationsEnabled());
        switchPushNotifications.setOnCheckedChangeListener((button, checked) -> {
            if (changingPushSetting) return;
            switchPushNotifications.setEnabled(false);
            if (!checked) {
                pushTokenRepository.removeTokenByDeviceIdAsync(preferencesManager.getDeviceId(), unit -> {
                    finishPushSetting(false, true);
                    return Unit.INSTANCE;
                }, error -> { finishPushSetting(false, false); return Unit.INSTANCE; });
            } else {
                FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
                    String userId = authRepository.getCurrentUserId();
                    if (!task.isSuccessful() || task.getResult() == null || userId == null) {
                        finishPushSetting(true, false);
                        return;
                    }
                    String token = task.getResult();
                    pushTokenRepository.storePushTokenAsync(token, userId, preferencesManager.getDeviceId(), unit -> {
                        preferencesManager.setLastPushToken(token);
                        finishPushSetting(true, true);
                        return Unit.INSTANCE;
                    }, error -> { finishPushSetting(true, false); return Unit.INSTANCE; });
                });
            }
        });
    }

    @Override
    public void onResume() {
        super.onResume();
        loadResponderProfile();
    }

    @Override
    public void onDestroyView() {
        profileRequest++;
        profileRefresh.setOnRefreshListener(null);
        profileRefresh = null;
        showingProfile = false;
        super.onDestroyView();
    }
}
