# Reporting data audit — 26 October 2026

## Scope and evidence

Read-only inspection of the live public REST schema (58 tables/views), published final report field coverage (15 rows), report forms, publication workflow, current export code and migrations. No database records were changed. Schema discovery covers exposed public tables, not private schemas or PostgreSQL internals. Field presence is not proof of accuracy or completeness.

The former custom export primarily used `incidents`: resident description, location, status, reporter and timestamps. That is useful for an intake register, but is not a monthly account of reviewed response findings.

## Which stored data belongs in which report

| Stored source | Reporting use | Boundary |
|---|---|---|
| incidents | Receipt reference/date, location, current response status, responsible station | Resident account and casualty alerts are not final findings. Receipt date is not incident occurrence time. |
| final_reports | Current published findings, agency-specific fields, publication date | Default source for the new report templates. One incident once. Latest publication wins. |
| final_report_versions | Historic publication snapshots | Do not append versions as extra incidents. Current export is a snapshot of current published findings. |
| final_report_drafts, responder_report_drafts | Preparation/review workflow | Excluded from published totals. |
| agency_stations, agencies, profiles | Responsible-station labels and authorization | Fresh authenticated active profile; Chief/Desk locked to own station. Admin can select agency. |
| incident_station_assignments, incident_agencies, backup_requests | Supporting agencies and deployments | Not additional incident counts. A future participation report must explicitly count deployments rather than incidents. |
| incident_status_history, incident_assignment_history, intake history/routes | Operational history | Keep separate from criminal case disposition and incident occurrence time. |
| incident_triage_assessments, incident_ai_reports, embeddings | AI advisory/evidence | Excluded from published statistical facts. |
| resource reservations, agency resources, dispatch recommendations/candidates/decisions | Dispatch planning and resource activity | Reservation is not proof of actual use or response outcome. |
| incident messages/updates, media, calls/transcripts | Communications and supporting evidence | Not bulk-exported as statistical data or attachments. |
| notifications, delivery tables, account/availability controls and other infrastructure | System operations | Not agency accomplishment measures. |

## Actual published data coverage

Across 15 published records, 10 have a narrative; 3 have MDRRMO patient counts/lists and response times; 5 have fire class; 4 have alarm classification; 1 has an explicitly stored fire cause; 1 has a police case reference. No published record currently contains a nonempty estimated-damage value. Field coverage is counted across all agencies, so these are not per-agency completeness percentages.

Existing fields support the following templates:

- General published register: reference, agency, responsible station, receipt/publication dates, published type and incident location.
- PNP response register: case reference, involved-person counts, evidence count, narrative/actions/outcome when recorded. No names or involved-person lists are mapped. Free-text narratives can still contain personal information.
- BFP response summary: fire class, alarm classification, explicit cause, damage estimate, injuries/deaths where recorded. Alarm is never used as a substitute for cause. Total victims/casualties are never assumed to mean deaths or injuries.
- MDRRMO tally: all eight original incident-type headings, month/quarter/station rows and selected measure. The original XLSX template export remains separately available unchanged.

## Gaps that an export cannot fill

PNP: consistent reviewed offense classification, official blotter/IRF references, investigator assignment, case disposition/progress, arrests and case-cleared/solved definitions are not consistently captured in published data. An emergency response marked resolved does not establish a solved crime. Do not generate crime solution/clearance rates from response status.

BFP: consistent final investigation cause, loss estimate, fire alarm progression/control/extinguishment times, occupancy classification and civilian/firefighter casualty splits are incomplete or absent. Do not derive these from AI, total affected people or generic status changes.

MDRRMO: detailed clinical/transport/age tables still depend on actual structured patient records. Existing spreadsheet merged-cell defects remain in the original-template export.

## Implemented report workflow

Reports → Create export now starts with published-report templates. Users can copy a preset, rename/reorder/remove/add supported columns, select an agency and custom date interval, select a register or category matrix, choose month/quarter/station rows, and select the measure. BFP matrices can use fire class, alarm classification or recorded cause. Templates save per user/station on the PC and can be shared as versioned JSON settings. Import validates settings; it does not run code or import records.

Preview shows actual scoped data and per-field completeness. Excel contains the readable table, supporting incident rows for summaries, and coverage counts. Numeric/date cells have native Excel types; filters, frozen headings and print settings are included. CSV is a plain table and cannot retain workbook formatting. Blank = missing, zero = recorded zero or no records in the selected group, and ≥ = known partial total. CSV text is guarded against spreadsheet formula injection.

Arbitrary uploaded XLSX-to-database mapping and Excel-style freeform cell design are not implemented. The new customization covers supported columns, labels, order, grouping, measures and reusable settings; the supplied MDRRMO workbook keeps its dedicated exact-template path.

The older resident/ongoing-incident export remains under Advanced and is distinct from published-report totals. No data-collection forms, publication authority or database schemas were changed in this work.

## Primary references used for preset scope

- PNP incident recording circular: https://elibrary.judiciary.gov.ph/thebookshelf/showdocs/10/77425 . It distinguishes incident records, investigator review, blotter entries and evolving case disposition. These response templates are not a replacement for CIRAS or signed IRFs.
- BFP 2022 accomplishment report: https://bfp.gov.ph/wp-content/uploads/2023/03/BFP-CY-Jan-to-Dec-2022-Highlights-of-Acomplishments.pdf . The user supplied the full local 81-page PDF after web retrieval returned HTTP 403. Its emergency-response sections were extracted and pages 7 and 14 were visually verified.

Agency presets are practical emergency-response reporting views, not certified copies of mandatory agency forms.

### BFP local-PDF follow-up

Pages 7–9 contain comparisons of structural/non-structural/transport fires, occupancy, vehicle type, causes and estimated losses. Pages 12–17 contain quarterly operations, civilian versus BFP injuries/deaths, alarm **upon arrival**, response-time bands, technical rescue and rescue/retrieval outcomes. These are the relevant portions for immediate emergency reports; prevention, inspection and administrative accomplishments elsewhere in the annual report are outside iReport's incident-only scope.

The current builder supports generic recorded cause/alarm/class/damage and injury/death fields where recorded. It does not yet replicate the annual publication. Fire class A/B/C is not the structural/non-structural/vehicular classification. A generic alarm field is not proof of alarm upon arrival, and general first-response timestamps are not automatically BFP arrival response times. Civilian/firefighter splits and rescued/retrieved outcomes require explicit structured fields before these tables can be populated reliably. No historical values were invented or relabeled from this PDF.

### BFP operations report implementation (Admin 1.3.33)

Uses the emergency-response sections of the supplied BFP 2022 accomplishments PDF as a structural reference (pages 7–17), not as an exact official form or a source of current incident values. The BFP preset now exports 11 monthly/quarterly summary worksheets, a supporting incident register, and field coverage. Custom date ranges remain available.

Admin final-report review now records operation, fire category, occupancy/involvement, cause group, arrival alarm, rescue type, separate civilian/firefighter outcomes, and dated call/scene arrival times under report_details.bfp_statistics. Desk review and Chief approval remain unchanged. Historical reports are not backfilled from AI guesses, generic victim counts, fire classes, or response-status timestamps. General root cause is preserved separately from alarm. Formatted PHP damage values are supported.

Validation: 38 focused tests passed across reporting, export, form permissions/persistence and document labels. Generated synthetic workbook imported/recalculated with Artifact Tool; no formula errors; summary renders inspected. Electron build succeeds. Repository-wide TypeScript check still reports existing unrelated errors in setup, MDRRMO IPC test, account settings, incident status sections, Calls, and IncidentDetail.
