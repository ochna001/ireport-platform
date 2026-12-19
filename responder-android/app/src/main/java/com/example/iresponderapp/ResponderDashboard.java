package com.example.iresponderapp;

import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.view.LayoutInflater;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.view.WindowCompat;
import androidx.fragment.app.Fragment;

import com.example.iresponderapp.supabase.AppNotification;
import com.example.iresponderapp.supabase.NotificationsRealtimeManager;
import com.example.iresponderapp.supabase.ResponderProfile;
import com.example.iresponderapp.supabase.SupabaseNotificationsRepository;
import com.example.iresponderapp.supabase.SupabaseResponderProfileRepository;
import com.google.android.material.bottomnavigation.BottomNavigationView;

import java.text.ParseException;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

import kotlin.Unit;

public class ResponderDashboard extends AppCompatActivity implements NotificationsRealtimeManager.Listener {

    private static final int REQUEST_NOTIFICATION_PERMISSION = 1001;

    private BottomNavigationView bottomNavigationView;
    private TextView headerUserName, headerUserAgency, headerProfileInitial;
    private FrameLayout headerProfileButton;
    private SupabaseResponderProfileRepository profileRepository;
    private SupabaseNotificationsRepository notificationsRepository;
    private NotificationsRealtimeManager realtimeManager;
    private TextView notificationBadge;
    private FrameLayout notificationContainer;
    private AlertDialog notificationsDialog;
    private boolean headerHasProfile;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_responder_dashboard);
        WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView()).setAppearanceLightStatusBars(true);

        initViews();
        setupHeader();
        requestNotificationPermissionIfNeeded();

        bottomNavigationView = findViewById(R.id.bottomNavigation);

        // Bottom navigation listener
        bottomNavigationView.setOnItemSelectedListener(item -> {
            Fragment fragment = null;
            int itemId = item.getItemId();
            if (itemId == R.id.nav_home) {
                fragment = new HomeFragment();
            } else if (itemId == R.id.nav_alert) {
                fragment = new AlertFragment();
            } else if (itemId == R.id.nav_forms) {
                fragment = new FormsFragment();
            } else if (itemId == R.id.nav_profile) {
                fragment = new ProfileFragment();
            }
            return loadFragment(fragment);
        });

        if (savedInstanceState == null) {
            boolean navigateToForms = getIntent().getBooleanExtra("NAVIGATE_TO_FORMS", false);
            if (navigateToForms) {
                bottomNavigationView.setSelectedItemId(R.id.nav_forms);
            } else {
                bottomNavigationView.setSelectedItemId(R.id.nav_home);
            }
            handleNotificationDeepLink(getIntent());
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && intent.getBooleanExtra("NAVIGATE_TO_FORMS", false) && bottomNavigationView != null) {
            bottomNavigationView.setSelectedItemId(R.id.nav_forms);
        }
        handleNotificationDeepLink(intent);
    }

    private void handleNotificationDeepLink(Intent intent) {
        if (intent == null) return;
        String incidentId = intent.getStringExtra("incident_id");
        if (incidentId == null || incidentId.isEmpty()) return;
        String chatScope = intent.getStringExtra("chat_scope");
        String title = intent.getStringExtra("title");
        String notificationId = intent.getStringExtra("notification_id");

        // Consume extras so rotation does not re-launch
        intent.removeExtra("incident_id");
        intent.removeExtra("chat_scope");
        intent.removeExtra("title");

        String lowerScope = chatScope != null ? chatScope.trim().toLowerCase() : "";
        String rawTitle = title != null ? title.trim() : "";
        boolean isTeamChat = "team".equals(lowerScope)
                || rawTitle.equalsIgnoreCase("Team chat message")
                || rawTitle.equalsIgnoreCase("Team chat");
        boolean isResidentChat = !isTeamChat && ("resident".equals(lowerScope)
                || rawTitle.equalsIgnoreCase("Resident message")
                || rawTitle.equalsIgnoreCase("Dispatcher message")
                || rawTitle.equalsIgnoreCase("Responder message"));
        Intent target = new Intent(this, (isTeamChat || isResidentChat)
                ? IncidentTeamChatActivity.class
                : ResponderDetailActivity.class);
        if (isResidentChat) target.putExtra("RESIDENT_CHAT", true);
        target.putExtra("INCIDENT_KEY", incidentId);
        if (notificationId != null && !notificationId.isEmpty()) {
            target.putExtra("notification_id", notificationId);
        }
        startActivity(target);
    }

    // Method to switch fragments
    private boolean loadFragment(Fragment fragment) {
        if (fragment != null) {
            getSupportFragmentManager()
                    .beginTransaction()
                    .replace(R.id.dashboardFragmentContainer, fragment)
                    .commit();
            return true;
        }
        return false;
    }

    private void initViews() {
        View headerView = findViewById(R.id.appHeader);
        headerUserName = headerView.findViewById(R.id.headerUserName);
        headerUserAgency = headerView.findViewById(R.id.headerUserAgency);
        headerProfileInitial = headerView.findViewById(R.id.headerProfileInitial);
        headerProfileButton = headerView.findViewById(R.id.headerProfileButton);
        notificationBadge = headerView.findViewById(R.id.notificationBadge);
        notificationContainer = headerView.findViewById(R.id.notificationContainer);

        IreportApp app = (IreportApp) getApplication();
        profileRepository = (SupabaseResponderProfileRepository) app.getResponderProfileRepository();
        notificationsRepository = app.getNotificationsRepository();
        realtimeManager = app.getNotificationsRealtimeManager();

        // Profile button click - go to profile tab
        headerProfileButton.setOnClickListener(v -> {
            bottomNavigationView.setSelectedItemId(R.id.nav_profile);
        });
        
        // Notification bell click - show notifications dialog
        if (notificationContainer != null) {
            notificationContainer.setOnClickListener(v -> openNotificationsList());
        }
    }
    
    @Override
    protected void onResume() {
        super.onResume();
        IreportApp app = (IreportApp) getApplication();
        app.ensureAuthReadyAsync(userId -> {
            if (isFinishing() || isDestroyed()) return Unit.INSTANCE;
            if (userId != null && !userId.isEmpty()) {
                app.startRealtimeNotifications();
            }
            if (realtimeManager != null) {
                realtimeManager.addListener(this);
            }
            loadNotificationCount();
            return Unit.INSTANCE;
        });
    }

    @Override
    protected void onDestroy() {
        if (notificationsDialog != null && notificationsDialog.isShowing()) {
            notificationsDialog.dismiss();
            notificationsDialog = null;
        }
        super.onDestroy();
    }
    
    @Override
    protected void onPause() {
        super.onPause();
        if (realtimeManager != null) {
            realtimeManager.removeListener(this);
        }
    }
    
    // --- NotificationsRealtimeManager.Listener implementation ---
    @Override
    public void onNewNotification(AppNotification notification) {
        // Unread count update is delivered right after by onUnreadCountChanged.
    }
    
    @Override
    public void onUnreadCountChanged(int count) {
        runOnUiThread(() -> updateNotificationBadge(count));
    }
    
    // --- Notification helpers ---
    private void loadNotificationCount() {
        if (notificationsRepository == null) return;
        notificationsRepository.loadUnreadCountAsync(
                count -> {
                    if (!isFinishing() && !isDestroyed()) {
                        runOnUiThread(() -> updateNotificationBadge(count));
                    }
                    return Unit.INSTANCE;
                },
                error -> Unit.INSTANCE
        );
    }
    
    private void updateNotificationBadge(int count) {
        if (notificationBadge == null) return;
        if (count > 0) {
            notificationBadge.setText(count > 99 ? "99+" : String.valueOf(count));
            notificationBadge.setVisibility(View.VISIBLE);
        } else {
            notificationBadge.setVisibility(View.GONE);
        }
    }
    
    private void openNotificationsList() {
        if (notificationsDialog != null && notificationsDialog.isShowing()) return;
        notificationsRepository.loadAllNotificationsAsync(
                notifications -> {
                    if (isFinishing() || isDestroyed()) return Unit.INSTANCE;
                    int visibleCount = Math.min(8, notifications.size());
                    showNotificationsDialog(
                            new ArrayList<>(notifications.subList(0, visibleCount)),
                            notifications.size() > visibleCount ? notifications : null
                    );
                    return Unit.INSTANCE;
                },
                error -> {
                    if (!isFinishing() && !isDestroyed()) {
                        Toast.makeText(this, "Failed to load notifications", Toast.LENGTH_SHORT).show();
                    }
                    return Unit.INSTANCE;
                }
        );
    }
    
    private void showNotificationsDialog(List<AppNotification> notifications, List<AppNotification> allNotifications) {
        if (isFinishing() || isDestroyed()) return;
        if (notificationsDialog != null && notificationsDialog.isShowing()) {
            notificationsDialog.dismiss();
        }
        View dialogView = LayoutInflater.from(this).inflate(R.layout.dialog_notifications, null);
        LinearLayout container = dialogView.findViewById(R.id.notificationsContainer);
        TextView emptyText = dialogView.findViewById(R.id.emptyText);
        TextView btnMarkAllRead = dialogView.findViewById(R.id.btnMarkAllRead);
        TextView btnSeeMore = dialogView.findViewById(R.id.btnSeeMore);
        TextView btnClose = dialogView.findViewById(R.id.btnClose);
        
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setView(dialogView)
                .create();
        notificationsDialog = dialog;
        dialog.setOnDismissListener(d -> {
            if (notificationsDialog == dialog) notificationsDialog = null;
        });
        
        if (notifications.isEmpty()) {
            container.setVisibility(View.GONE);
            emptyText.setVisibility(View.VISIBLE);
            btnMarkAllRead.setVisibility(View.GONE);
            btnSeeMore.setVisibility(View.GONE);
        } else {
            container.setVisibility(View.VISIBLE);
            emptyText.setVisibility(View.GONE);
            
            LayoutInflater inflater = LayoutInflater.from(this);
            for (AppNotification notif : notifications) {
                View itemView = inflater.inflate(R.layout.item_notification, container, false);
                
                TextView titleView = itemView.findViewById(R.id.notificationTitle);
                TextView bodyView = itemView.findViewById(R.id.notificationBody);
                TextView timeView = itemView.findViewById(R.id.notificationTime);
                View unreadIndicator = itemView.findViewById(R.id.unreadIndicator);
                
                titleView.setText(com.example.iresponderapp.supabase.AdminDisplayNames.format(notif.getTitle()));
                bodyView.setText(com.example.iresponderapp.supabase.AdminDisplayNames.format(notif.getBody()));
                timeView.setText(formatNotificationTime(notif.getCreatedAt()));
                unreadIndicator.setVisibility(notif.isRead() ? View.INVISIBLE : View.VISIBLE);
                
                itemView.setOnClickListener(v -> {
                    if (notif.getIncidentId() != null && !notif.getIncidentId().isEmpty()) {
                        String rawTitle = notif.getTitle() != null ? notif.getTitle().trim() : "";
                        boolean isTeamChat = rawTitle.equalsIgnoreCase("Team chat message")
                                || rawTitle.equalsIgnoreCase("Team chat");
                        boolean isResidentChat = !isTeamChat && (
                                rawTitle.equalsIgnoreCase("Resident message")
                                        || rawTitle.equalsIgnoreCase("Dispatcher message")
                                        || rawTitle.equalsIgnoreCase("Responder message"));
                        Intent intent = new Intent(this, (isResidentChat || isTeamChat) ? IncidentTeamChatActivity.class : ResponderDetailActivity.class);
                        if (isResidentChat) intent.putExtra("RESIDENT_CHAT", true);
                        intent.putExtra("INCIDENT_KEY", notif.getIncidentId());
                        startActivity(intent);
                        
                        if (!notif.isRead()) {
                            notificationsRepository.markAsReadAsync(notif.getId(),
                                    unit -> {
                                        loadNotificationCount();
                                        return Unit.INSTANCE;
                                    },
                                    error -> Unit.INSTANCE
                            );
                        }
                        if (dialog.isShowing()) dialog.dismiss();
                    } else {
                        Toast.makeText(this, "No incident linked", Toast.LENGTH_SHORT).show();
                    }
                });
                
                container.addView(itemView);
            }
        }

        if (allNotifications != null) {
            btnSeeMore.setVisibility(View.VISIBLE);
            btnSeeMore.setText("See all (" + allNotifications.size() + ")");
            btnSeeMore.setOnClickListener(v -> {
                if (dialog.isShowing()) dialog.dismiss();
                showNotificationsDialog(allNotifications, null);
            });
        } else {
            btnSeeMore.setVisibility(View.GONE);
        }
        
        btnMarkAllRead.setOnClickListener(v -> {
            notificationsRepository.markAllAsReadAsync(
                    unit -> {
                        if (isFinishing() || isDestroyed()) return Unit.INSTANCE;
                        loadNotificationCount();
                        Toast.makeText(this, "All marked as read", Toast.LENGTH_SHORT).show();
                        if (dialog.isShowing()) dialog.dismiss();
                        return Unit.INSTANCE;
                    },
                    error -> {
                        if (!isFinishing() && !isDestroyed()) {
                            Toast.makeText(this, "Failed to mark as read", Toast.LENGTH_SHORT).show();
                        }
                        return Unit.INSTANCE;
                    }
            );
        });
        
        btnClose.setOnClickListener(v -> dialog.dismiss());
        dialog.show();
    }
    
    private String formatNotificationTime(String createdAt) {
        if (createdAt == null || createdAt.isEmpty()) return "";
        try {
            SimpleDateFormat inputFormat = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.getDefault());
            inputFormat.setTimeZone(java.util.TimeZone.getTimeZone("UTC"));
            Date date = inputFormat.parse(createdAt.substring(0, Math.min(19, createdAt.length())));
            if (date != null) {
                long diff = System.currentTimeMillis() - date.getTime();
                long minutes = diff / (60 * 1000);
                long hours = diff / (60 * 60 * 1000);
                long days = diff / (24 * 60 * 60 * 1000);
                
                if (minutes < 1) return "Just now";
                if (minutes < 60) return minutes + "m ago";
                if (hours < 24) return hours + "h ago";
                if (days < 7) return days + "d ago";
                
                SimpleDateFormat outputFormat = new SimpleDateFormat("MMM d", Locale.getDefault());
                return outputFormat.format(date);
            }
        } catch (ParseException e) {
            // Ignore
        }
        return "";
    }

    private void requestNotificationPermissionIfNeeded() {
        // Android 13+ silently denies POST_NOTIFICATIONS until requested.
        // Without this, push + realtime notifications never reach the user.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            String permission = "android.permission.POST_NOTIFICATIONS";
            if (ContextCompat.checkSelfPermission(this, permission)
                    != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(
                        this,
                        new String[]{permission},
                        REQUEST_NOTIFICATION_PERMISSION
                );
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQUEST_NOTIFICATION_PERMISSION) {
            boolean granted = grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (!granted) {
                Toast.makeText(
                        this,
                        "Notifications are off. You may miss incident alerts.",
                        Toast.LENGTH_LONG
                ).show();
            }
        }
    }

    private void setupHeader() {
        profileRepository.loadCurrentProfileAsync(
                profile -> {
                    if (!isFinishing() && !isDestroyed() && !headerHasProfile && profile != null) {
                        updateHeaderFromProfile(profile);
                    }
                    return Unit.INSTANCE;
                },
                error -> Unit.INSTANCE
        );
    }

    void updateHeaderFromProfile(ResponderProfile profile) {
        headerHasProfile = true;
        String name = profile.getDisplayName();
        name = name == null ? "" : name.trim().replaceAll("\\s+", " ");
        if (name.isEmpty()) {
            headerUserName.setText(R.string.responder_header_default_name);
            headerProfileInitial.setText(R.string.responder_header_default_initial);
        } else {
            headerUserName.setText(name);
            String firstInitial = name.substring(0, name.offsetByCodePoints(0, 1));
            int lastWord = name.lastIndexOf(' ') + 1;
            String lastInitial = lastWord == 0 ? ""
                    : name.substring(lastWord, name.offsetByCodePoints(lastWord, 1));
            headerProfileInitial.setText((firstInitial + lastInitial).toUpperCase(Locale.ROOT));
        }

        String agencyName = "";
        if (profile.getAgencyId() != null) {
            switch (profile.getAgencyId()) {
                case 1: agencyName = "PNP"; break;
                case 2: agencyName = "BFP"; break;
                case 3:
                case 4: agencyName = "MDRRMO"; break;
                default: break;
            }
        }
        headerUserAgency.setText(agencyName);
        headerUserAgency.setVisibility(agencyName.isEmpty() ? View.GONE : View.VISIBLE);
    }
}
