package com.example.iresponderapp;

import android.content.Intent;
import android.os.Bundle;
import android.text.Editable;
import android.text.TextWatcher;
import androidx.fragment.app.Fragment;
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.EditText;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.TextView;

import com.example.iresponderapp.supabase.FinalReportDraft;
import com.example.iresponderapp.supabase.IncidentReferenceFormatter;
import com.example.iresponderapp.supabase.SupabaseIncidentsRepository;
import com.example.iresponderapp.supabase.SupabaseFinalReportDraftsRepository;
import com.example.iresponderapp.supabase.SupabaseUnitReportsRepository;
import com.example.iresponderapp.supabase.UnitReport;
import com.example.iresponderapp.util.IncidentTimeFormatter;

import kotlin.Unit;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

public class FormsFragment extends Fragment {

    private LinearLayout formsListContainer;
    private SwipeRefreshLayout swipeRefreshLayout;
    private EditText searchBar;
    private SupabaseUnitReportsRepository unitReportsRepository;
    private SupabaseFinalReportDraftsRepository draftsRepository;
    private SupabaseIncidentsRepository incidentsRepository;
    private final List<Object> cachedItems = new ArrayList<>();
    private String searchQuery = "";
    private boolean isLoading = false;

    public FormsFragment() {
        // Required empty public constructor
    }

    @Override
    public View onCreateView(LayoutInflater inflater, ViewGroup container, Bundle savedInstanceState) {
        View view = inflater.inflate(R.layout.fragment_forms, container, false);
        formsListContainer = view.findViewById(R.id.formsListContainer);
        swipeRefreshLayout = view.findViewById(R.id.swipeRefreshLayout);
        searchBar = view.findViewById(R.id.searchBar);

        IreportApp app = (IreportApp) requireActivity().getApplication();
        unitReportsRepository = (SupabaseUnitReportsRepository) app.getUnitReportsRepository();
        draftsRepository = app.getFinalReportDraftsRepository();
        incidentsRepository = (SupabaseIncidentsRepository) app.getIncidentsRepository();

        swipeRefreshLayout.setOnRefreshListener(this::loadAllReports);

        if (searchBar != null) {
            searchBar.addTextChangedListener(new TextWatcher() {
                @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
                @Override public void onTextChanged(CharSequence s, int start, int before, int count) {
                    searchQuery = s != null ? s.toString().trim().toLowerCase(Locale.US) : "";
                    displayAllItems(cachedItems);
                }
                @Override public void afterTextChanged(Editable s) {}
            });
        }

        return view;
    }

    @Override
    public void onResume() {
        super.onResume();
        if (formsListContainer != null) formsListContainer.removeAllViews();
        if (unitReportsRepository != null) {
            loadAllReports();
        }
    }

    private void loadAllReports() {
        if (isLoading) return;
        isLoading = true;

        List<Object> allItems = new ArrayList<>();

        unitReportsRepository.loadAllMyReportsAsync(
                reports -> {
                    if (getContext() == null) {
                        isLoading = false;
                        return Unit.INSTANCE;
                    }
                    allItems.addAll(reports);

                    draftsRepository.getAllMyDraftsAsync(
                            drafts -> {
                                if (getContext() == null) {
                                    isLoading = false;
                                    return Unit.INSTANCE;
                                }
                                allItems.addAll(drafts);
                                cachedItems.clear();
                                cachedItems.addAll(allItems);
                                displayAllItems(cachedItems);
                                return Unit.INSTANCE;
                            },
                            error -> {
                                android.util.Log.e("FormsFragment", "Failed to load drafts: " + error.getMessage());
                                cachedItems.clear();
                                cachedItems.addAll(allItems);
                                displayAllItems(cachedItems);
                                return Unit.INSTANCE;
                            }
                    );
                    return Unit.INSTANCE;
                },
                throwable -> {
                    isLoading = false;
                    if (swipeRefreshLayout != null) {
                        swipeRefreshLayout.setRefreshing(false);
                    }
                    return Unit.INSTANCE;
                }
        );
    }

    private String formatPhtDate(String createdAt) {
        if (createdAt == null || createdAt.isEmpty()) return "--";
        try {
            Date parsed = IncidentTimeFormatter.parse(createdAt);
            if (parsed != null) {
                SimpleDateFormat fmt = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
                fmt.setTimeZone(TimeZone.getTimeZone("Asia/Manila"));
                return fmt.format(parsed);
            }
        } catch (Exception ignored) {
            // Fall back to prefix substring below
        }
        return createdAt.length() >= 10 ? createdAt.substring(0, 10) : "--";
    }

    private String normalizeAgency(String agency) {
        if (agency == null) return "GENERAL";
        String upper = agency.trim().toUpperCase(Locale.US);
        return "PDRRMO".equals(upper) ? "MDRRMO" : upper;
    }

    private int agencyBadgeColor(String normalizedAgency) {
        switch (normalizedAgency) {
            case "PNP": return 0xFF1565C0;
            case "BFP": return 0xFFD32F2F;
            case "MDRRMO": return 0xFF388E3C;
            default: return 0xFF757575;
        }
    }

    private boolean matchesQuery(String... haystacks) {
        if (searchQuery.isEmpty()) return true;
        for (String h : haystacks) {
            if (h != null && h.toLowerCase(Locale.US).contains(searchQuery)) return true;
        }
        return false;
    }

    private void displayAllItems(List<Object> allItems) {
        if (getContext() == null) {
            isLoading = false;
            return;
        }

        formsListContainer.removeAllViews();
        LayoutInflater inflater = LayoutInflater.from(getContext());

        for (Object item : allItems) {
            if (item instanceof UnitReport) {
                UnitReport report = (UnitReport) item;
                try {
                    final String incidentKey = report.getIncidentId();
                    String agency = normalizeAgency(report.getAgency());
                    String title = report.getTitle() != null ? report.getTitle() : agency + " Report";
                    String date = formatPhtDate(report.getCreatedAt());
                    String refPreview = IncidentReferenceFormatter.format(null, incidentKey);
                    if (!matchesQuery(refPreview, incidentKey, agency, title, date, "submitted")) continue;

                    final String reportType = getReportType(report);
                    View row = inflater.inflate(R.layout.item_submitted_form, formsListContainer, false);

                    TextView incidentIdView = row.findViewById(R.id.rowIncidentId);
                    incidentIdView.setText(refPreview);
                    loadPublicReference(incidentKey, incidentIdView);
                    ((TextView) row.findViewById(R.id.rowPrimaryName)).setText(title);
                    ((TextView) row.findViewById(R.id.rowDate)).setText(date);

                    TextView agencyBadge = row.findViewById(R.id.rowAgencyBadge);
                    agencyBadge.setText(agency);
                    if (agencyBadge.getBackground() != null) {
                        agencyBadge.getBackground().mutate().setTint(agencyBadgeColor(agency));
                    }

                    row.findViewById(R.id.rowDraftBadge).setVisibility(View.GONE);

                    ImageButton btnEdit = row.findViewById(R.id.btnRowEdit);
                    btnEdit.setImageResource(R.drawable.ic_view_report);
                    btnEdit.setImageTintList(android.content.res.ColorStateList.valueOf(0xFF4A5F5C));
                    btnEdit.setContentDescription("View submitted report");
                    btnEdit.setOnClickListener(v -> openEditForm(agency, incidentKey, reportType));
                    btnEdit.setVisibility(View.GONE);
                    unitReportsRepository.loadFieldReportSubmissionPermissionAsync(incidentKey, permission -> {
                        if (isAdded()) btnEdit.setVisibility(permission.viewAllowed() ? View.VISIBLE : View.GONE);
                        return Unit.INSTANCE;
                    }, error -> Unit.INSTANCE);

                    formsListContainer.addView(row);
                } catch (Exception e) {
                    e.printStackTrace();
                }
            } else if (item instanceof FinalReportDraft) {
                FinalReportDraft draft = (FinalReportDraft) item;
                try {
                    final String incidentKey = draft.getIncidentId();
                    String agency = normalizeAgency(draft.getAgencyType());
                    String title = agency + " Report (Draft)";
                    String date = formatPhtDate(draft.getCreatedAt());
                    String refPreview = IncidentReferenceFormatter.format(null, incidentKey);
                    if (!matchesQuery(refPreview, incidentKey, agency, title, date, "draft")) continue;

                    View row = inflater.inflate(R.layout.item_submitted_form, formsListContainer, false);

                    TextView incidentIdView = row.findViewById(R.id.rowIncidentId);
                    incidentIdView.setText(refPreview);
                    loadPublicReference(incidentKey, incidentIdView);
                    ((TextView) row.findViewById(R.id.rowPrimaryName)).setText(title);
                    ((TextView) row.findViewById(R.id.rowDate)).setText(date);

                    TextView agencyBadge = row.findViewById(R.id.rowAgencyBadge);
                    agencyBadge.setText(agency);
                    if (agencyBadge.getBackground() != null) {
                        agencyBadge.getBackground().mutate().setTint(agencyBadgeColor(agency));
                    }

                    row.findViewById(R.id.rowDraftBadge).setVisibility(View.VISIBLE);

                    ImageButton btnEdit = row.findViewById(R.id.btnRowEdit);
                    btnEdit.setVisibility(View.GONE);
                    unitReportsRepository.loadFieldReportSubmissionPermissionAsync(incidentKey, permission -> {
                        if (isAdded()) btnEdit.setVisibility(permission.editingAllowed() ? View.VISIBLE : View.GONE);
                        return Unit.INSTANCE;
                    }, error -> Unit.INSTANCE);
                    btnEdit.setOnClickListener(v -> {
                        String reportType = "";
                        try {
                            org.json.JSONObject details = new org.json.JSONObject(draft.getDraftDetails().toString());
                            reportType = details.optString("report_type");
                            if (reportType.isEmpty() && (details.has("disaster_type") || details.has("disaster_type_position"))) reportType = "DISASTER";
                        } catch (Exception ignored) {}
                        openDraftForm(agency, incidentKey, reportType);
                    });

                    formsListContainer.addView(row);
                } catch (Exception e) {
                    e.printStackTrace();
                }
            }
        }

        isLoading = false;
        if (swipeRefreshLayout != null) {
            swipeRefreshLayout.setRefreshing(false);
        }
    }

    private void loadPublicReference(String incidentId, TextView target) {
        if (incidentId == null || incidentsRepository == null) return;
        incidentsRepository.loadIncidentByIdAsync(
                incidentId,
                incident -> {
                    if (incident != null && isAdded()) {
                        target.setText(IncidentReferenceFormatter.format(incident.getIncidentReference(), incident.getId()));
                    }
                    return Unit.INSTANCE;
                },
                error -> Unit.INSTANCE
        );
    }

    private String getReportType(UnitReport report) {
        try {
            if (report.getDetails() != null) {
                org.json.JSONObject details = new org.json.JSONObject(report.getDetails().toString());
                return details.optString("report_type", "MEDICAL");
            }
        } catch (Exception e) {
            e.printStackTrace();
        }
        return "MEDICAL";
    }

    private Class<?> resolveTargetActivity(String rawAgency, String reportType) {
        String agency = normalizeAgency(rawAgency);
        if ("GENERAL".equalsIgnoreCase(reportType)) {
            return GeneralReportFormActivity.class;
        } else if ("PNP".equals(agency)) {
            return PnpReportFormActivity.class;
        } else if ("BFP".equals(agency)) {
            return BfpReportFormActivity.class;
        } else if ("MDRRMO".equals(agency)) {
            return "DISASTER".equalsIgnoreCase(reportType)
                    ? MdrrmoDisasterReportFormActivity.class
                    : MdrrmoReportFormActivity.class;
        }
        return GeneralReportFormActivity.class;
    }

    private void openEditForm(String agency, String incidentKey, String reportType) {
        if (getContext() == null) return;
        Intent intent = new Intent(getContext(), resolveTargetActivity(agency, reportType));
        intent.putExtra("INCIDENT_KEY", incidentKey);
        intent.putExtra("INCIDENT_AGENCY", normalizeAgency(agency));
        intent.putExtra("IS_EDIT_MODE", true);
        startActivity(intent);
    }

    private void openDraftForm(String agency, String incidentKey, String reportType) {
        if (getContext() == null) return;
        Intent intent = new Intent(getContext(), resolveTargetActivity(agency, reportType));
        intent.putExtra("INCIDENT_KEY", incidentKey);
        intent.putExtra("INCIDENT_AGENCY", normalizeAgency(agency));
        intent.putExtra("IS_DRAFT_MODE", true);
        startActivity(intent);
    }
}
