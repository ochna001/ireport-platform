# Incident workflow status audit — 22 October 2026

## Scope and result

Reviewed Admin, resident and responder source, the installed Supabase constraints,
selected live workflow function definitions, scheduler entries, and aggregate data.
This is a source and database audit; no real incidents were advanced, reassigned,
reopened, or corrected to reproduce the findings. Device journeys were not run.

**Result: the main workflow has useful safeguards, but its status handling is not
consistent across all paths.** Findings below distinguish existing data from code
paths and display problems. Only the final-report template/access fixes were
implemented during this work; the other findings remain open.

## Quick fix completed: rejected-report access and unknown template

Clarification after the initial audit: the reported case was a rejected,
unassigned report whose response final-report modal remained enabled. Replacing
its PNP fallback with a general template did not fix that access problem.
The Final Report section now shows “Final report not applicable” for rejected
reports, with no create/edit/review/publish controls. Both modal entry points and
the editor itself refuse to open for Rejected. The server draft-save and publish
RPCs also reject that state through migration
`20261022190000_rejected_report_final_report_guard`, including requests from older
builds. Existing history/drafts are preserved.
The Admin dev preview was started with `npm run dev`; Vite successfully compiled
the changed detail page and modal. The server guards were confirmed installed.

Previously a missing agency defaulted to PNP; an explicit `unknown` agency also
rendered the PNP editor, but its serialization fell through to an empty narrative.
The draft table additionally rejected `unknown`.

The editor now provides a General report with narrative, actions taken and outcome.
It validates the narrative before review, saves/restores the general fields,
preserves additional imported details, and does not invent a police assignment.
PDRRMO is mapped to the existing MDRRMO editor. Form state resets on loading another
incident so previous incident fields do not become the next incident's defaults.

Migration `20261022180000_general_final_report_template` is applied and recorded.
It adds `unknown` to the draft agency constraint. Existing author, revision,
arrival, primary lead-report, and publish permissions remain in place. A general
draft does not authorize publication of an unassigned incident.

Sources: [editor](C:/Projects/ireport-admin/src/renderer/components/FinalReportModal.tsx:416),
[migration](C:/Projects/ireport_v1/supabase/migrations/20261022180000_general_final_report_template.sql:1).
Admin `npm run build` passed. No installer was packaged.
The full TypeScript check still reports existing errors in test setup, account
maintenance, section initialization, Calls, and an assessment cast in IncidentDetail.
It reported no errors in the changed FinalReportModal or main-process file.

## The different status layers

These represent different things and should not be treated as one progression.

| Layer | Stored states | Meaning / current handling |
|---|---|---|
| Incident | `ai_routing`, `pending`, `assigned`, `in_progress`, `resolved`, `closed`, `rejected` | The actual live incident CHECK constraint permits these seven states. |
| AI processing | `pending`, `processing`, `completed`, `failed` | Whether analysis ran; `completed` does not mean the incident is resolved. |
| Intake responsibility | `main_dispatcher`, `accepted`, legacy `awaiting_acceptance` / `transfer_pending` | Current direct routing uses internal `accepted` to mean the station is responsible. There is no required acceptance action. |
| Chief supervision | `pending`, `admin_fallback`, `completed`, legacy `acknowledged` | A supervisory task, independent of incident resolution and final publication. Highest fresh structured priority creates it. |
| Station team | `pending`, `accepted`, `assigned`, `in_progress`, `completed`, `released` | Team documentation and operational holding are separate: also inspect `operational_released_at`. |
| Individual responder | Assigned, arrived, completed ID arrays | Individual arrival and contribution cannot safely be inferred from the incident badge alone. |
| Responder draft | `draft`, `ready_for_review` | Unsubmitted working documentation; a `unit_reports` row is the submitted contribution. |
| Official report | `draft`, `ready_for_review`, `published` | Publishing closes the incident and preserves a publication snapshot/version. |
| Assistance | `pending`, `acknowledged`, `assigned`, `resolved`, `cancelled`, `rejected` | Separate request lifecycle. Its legacy acceptance process was not removed by the intake change. |
| Notification | `is_read`; computed Needs attention grouping | Read/unread and incident action requirements are independent. Marking an alert read does not advance an incident. |

### Intended normal sequence

1. Receipt enters `ai_routing` or `pending` depending on reporting entry point.
2. Agent K selects an agency; automatic routing establishes station responsibility.
   Agency selection checks coverage, available desk staff, a free field responder
   and a free vehicle. This reads capacity and reserves nothing.
3. Fresh highest priority additionally assigns Chief supervision, with Admin
   fallback when appropriate. The desk can keep coordinating without waiting.
4. Staff manually select a named lead, other responders and resources: `assigned`.
5. Individual verified arrival updates the team and incident to `in_progress`.
6. Responders submit contributions. Team documentation may become `completed`;
   that alone does not reliably mean its operational hold has ended.
7. Operational resolution should mean response work is finished: `resolved`.
8. Reviewed official publication means the record is finalized: `closed`.

Rejection is a separate disposition for an unassigned report, with a reason.
Reopening should be an explicit authorized action with an auditable reason.

## Findings, ordered by practical impact

### 1. High — existing Assigned records can have no responders

**Live observation:** 47 of 52 `assigned` incidents have no primary responder,
no responder IDs, and no unreleased station team containing named responders.
Another three `pending` / `ai_routing` incidents retain a canonical field station
without named responders. Intake owner station is a separate field and was not
counted as an operational assignment here.

The new routing and dispatch boundaries prevent the same shape through the normal
new workflow, but they do not repair old rows. Admin and resident badges can claim
a responder is assigned; there is nobody for the responder app to show the report
to. This can look like reports are missing between apps.

**Recommended fix:** review and reconcile historical assignment rows, preserving
history. Convert station responsibility into intake routing where appropriate;
require an explicit real team before retaining Assigned. Never invent an officer
to satisfy an invariant. Display an assignment-incomplete warning in the meantime.

Sources: [boundary](C:/Projects/ireport_v1/supabase/migrations/20261022160000_direct_review_routing.sql:55),
[resident label](C:/Projects/ireport_v1/lib/residentReportPresentation.ts:51).

### 2. High — server transitions are broader than the Admin transition menu

The Admin menu offers a transition matrix, and `reopen_incident` requires Admin.
However, `dispatch_incident_assignment` blocks a currently Closed incident but
does not generally block leaving Resolved through its normal Pending / Assigned
branches. Its terminal-note protection runs when the requested status equals the
existing terminal status. A correctly authorized station dispatcher can reach a
Resolved-to-Pending path with an empty roster without using Admin-only reopen.

This is a code-path finding, not a mutation attempted against a real incident.

**Recommended fix:** enforce the allowed transition matrix on the server. Require
the explicit reopen procedure for transitions out of terminal states. Keep legacy
aliases at the API boundary, with the same authorization rules.

Sources: live `dispatch_incident_assignment` and `reopen_incident` definitions;
[dispatch base](C:/Projects/ireport_v1/supabase/migrations/20261003224500_reconcile_station_teams_and_resources.sql:999),
[terminal-note patch](C:/Projects/ireport_v1/supabase/migrations/20261018223000_align_incident_action_workflows.sql:12),
[UI transitions](C:/Projects/ireport-admin/src/renderer/pages/IncidentDetail.tsx:1984).

### 3. High — Resolve and Publish follow different completion policies

The installed dispatch procedure requires all lead responders' documentation
and no pending assistance before allowing Resolve.
The publication procedure requires the selected primary lead's report and then
closes the incident, completing/releasing participating teams even when other
contributions are missing. The lead-only publication rule matches the user's
chosen policy; the Resolve path still follows the older all-members policy.

There is also a participating-team completion check in Resolve, but it runs after
the terminal-status trigger has already marked teams completed. It must not be
treated as proof that all supporting responders independently documented completion.

**Impact:** a desk may be unable to Resolve a response but able to Publish and
close it. This encourages using publication to get around an operational blocker.

**Recommended fix:** decide operational completion independently of optional
contributions, align Resolve with the lead-based reporting policy, and keep final
publication as a distinct documentation action. Preserve honest missing-report
history rather than marking missing individual reports as submitted.

Sources: live `dispatch_incident_assignment` / `publish_final_report`;
[Resolve guard](C:/Projects/ireport_v1/supabase/migrations/20261003224500_reconcile_station_teams_and_resources.sql:1183),
[lead publication rule](C:/Projects/ireport_v1/supabase/migrations/20261003224500_reconcile_station_teams_and_resources.sql:678).

### 4. High — old responder completion still has different side effects

The installed `complete_my_station_assignment` endpoint remains accessible for
compatibility. It can resolve an assistance request when a team completes without
checking `operational_released_at`, and its incident auto-resolution condition
uses unfinished documentation counts. The newer contribution endpoint additionally
checks outstanding operational holds before auto-resolving and before resolving
assistance. Current Kotlin also retains the old completion RPC in its status API.

Both paths retain authentication and report requirements; this finding concerns
what completion means and the resulting release/assistance state.

**Recommended fix:** keep the old RPC signature but make it share the new completion
and release policy. An old client should not produce a different incident outcome.
No currently resolved assistance request was found with a held team in this audit.

Sources: live `complete_my_station_assignment` / `submit_responder_contribution`;
[base completion behavior](C:/Projects/ireport_v1/supabase/migrations/20261002100000_atomic_admin_responder_workflow.sql:932),
[new hold guard](C:/Projects/ireport_v1/supabase/migrations/20261007160000_explicit_station_operational_release.sql),
[Kotlin caller](C:/Projects/Ireport/app/src/main/java/com/example/iresponderapp/supabase/Repositories.kt:763).

### 5. Medium — AI routing can remain stale without the independent watchdog

**Live observation:** 16 incidents remain `ai_routing` beyond 15 minutes: 14 have
AI processing `pending`, and two have AI processing `completed`. The independent
`promote_stalled_ai_routing_incidents()` function and its scheduled invocation
are absent from the live database, although a migration exists locally.

Pending sections still include these reports, so they are not necessarily hidden
from Admin. The phase and analysis state remain contradictory or stale, and a
worker-only fallback cannot help while the worker is stopped.

**Recommended fix:** reconcile receipt/analysis completion and add a compatible
independent fallback to Pending/Admin review. Review the old migration before
applying: its unconditional reset of agency/AI status should preserve any already
completed assessment and established station responsibility.

Source: [unapplied watchdog migration](C:/Projects/ireport_v1/supabase/migrations/20260602_stalled_ai_routing_promoter.sql:66).

### 6. Medium — Chief fallback does not recover just because availability changes

`refresh_incident_chief_review` returns early when assessment hash and station
match an existing review. Chief selection occurs after that return. An open
`admin_fallback` review with no available Chief therefore does not get a Chief
when one becomes available under the same assessment; a previously selected
Chief becoming unavailable is similarly not reconsidered. The refresh cron does
not override this early return. There are currently no live Chief review rows,
so this is a code-path issue, not an observed failed escalation.

**Recommended fix:** re-evaluate availability for open reviews while preserving
completed outcomes and preventing duplicate escalation notifications.

Source: [early return before Chief selection](C:/Projects/ireport_v1/supabase/migrations/20261022140000_chief_led_urgent_review.sql:79).

### 7. Medium — client status vocabulary exceeds the database vocabulary

Admin filters offer `received`, `responding` and `cancelled`, but the live incident
constraint does not store these values. `responding` is accepted by legacy progress
APIs and normalized to `in_progress`; `ai_routing` is displayed as Received. Filtering
for Received using exact `received` therefore does not retrieve `ai_routing` rows.
The resident presentation does not map literal `received` to its received state.

**Recommended fix:** keep readable legacy values, translate display filters to
canonical stored values, and offer only supported actions. Cancellation of an
assistance request must remain distinct from cancelling an incident.

Sources: live `incidents_status_check`;
[Admin filters](C:/Projects/ireport-admin/src/renderer/utils/incidentStatus.ts:28),
[resident switch](C:/Projects/ireport_v1/lib/residentReportPresentation.ts:31).

### 8. Medium — In progress cannot tell residents whether someone has arrived

Admin can set In progress as an operational action. Verified responder arrival
also writes In progress and individual arrived IDs. Resident presentation maps
both In progress and legacy Responding to the same general response milestone;
the declared `on_scene` milestone has no status mapping. Arrival evidence exists
but is not used by that resident presentation.

**Recommended fix:** retain the existing canonical incident codes for old clients,
derive “On scene” from verified arrival evidence, and label traveling/response work
separately. Never infer individual arrival from the incident badge. The current
server contribution arrival guard should remain.

Sources: [resident mapping](C:/Projects/ireport_v1/lib/residentReportPresentation.ts:58),
[verified arrival](C:/Projects/ireport_v1/supabase/migrations/20261008210000_automatic_release_and_individual_arrival.sql:48),
[individual UI gate](C:/Projects/Ireport/app/src/main/java/com/example/iresponderapp/supabase/SupabaseModels.kt:290).

### 9. Medium — mobile timelines hide a reopen-to-Pending transition

Resident and responder timelines filter out every Pending / AI routing status
event. Admin reopening can legitimately return an incident to Pending when there
is no restorable team. The event is recorded but these mobile timelines remove
it; notification generation/filtering also does not expose Pending as a resident
milestone. A user can see the old closure without the explanation for resumption.

**Recommended fix:** suppress redundant initial receipt events only. Keep explicit
reopen and return-to-review transitions, using their recorded actor/reason.

Sources: [resident history filter](C:/Projects/ireport_v1/app/incident-details.tsx:259),
[responder history filter](C:/Projects/Ireport/app/src/main/java/com/example/iresponderapp/ResponderDetailActivity.java:614),
[notification filtering](C:/Projects/ireport_v1/lib/residentNotifications.ts:39).

### 10. Medium — final report stages treat an earlier publication as current completion

The Admin report stepper completes all steps whenever any `finalReport` exists.
Reopening preserves that prior publication, so the screen can show Published
completion while the current incident is open and a new draft needs work. The
database versioning is present; the display does not distinguish the prior record
from completion of the reopened workflow.

**Recommended fix:** show “Previously published — reopened” with the old version,
and derive the current stepper from incident state and the current draft revision.
Reopen also restores historical teams and considers previous contributions; clarify
whether a reopen is a record correction or a renewed response before changing how
old reports satisfy completion.

Source: [stepper](C:/Projects/ireport-admin/src/renderer/pages/IncidentDetail.tsx:3464);
live `reopen_incident` and versioned `publish_final_report`.

### 11. Medium — remaining template/import assumptions can misdocument a response

BFP final review requires a fire location and class of fire for every BFP report.
Agent K can route an extrication need to BFP without a fire. The editor also
prefills from the latest responder report without applying the agency check used
by the explicit Import button. In a multi-agency incident, that latest report
may be a supporting agency's document rather than the lead's report.

**Recommended fix:** support BFP non-fire response documentation and select the
lead contribution using responder/station/agency identity before prefilling.
Keep other agencies' contributions available as supporting records.

Sources: [BFP validation](C:/Projects/ireport-admin/src/renderer/components/FinalReportModal.tsx:741),
[automatic prefill](C:/Projects/ireport-admin/src/renderer/components/FinalReportModal.tsx:514),
[capability-based routing](C:/Projects/ireportAi-agentK-v1/src/agent_k_core/intake_routing.py:23).

### 12. Medium — resident notification status is inferred from free text

The notification parser searches combined title/body for regex matches and takes
the first matching state. Assigned precedes Resolved/Closed. A body mentioning
assigned responders can therefore override a terminal title in a historical or
alternate template. The newer rejection text “could not be accepted” is also not
one of this parser's rejection patterns.

**Recommended fix:** prefer structured event/status metadata, with an exact title
mapping and text heuristics only as a fallback for older notifications. Preserve
legacy notification read IDs and recipients.

Source: [notification parser](C:/Projects/ireport_v1/lib/residentNotifications.ts:12).

## Display clarification, lower priority

Admin groups Resolved and Closed under “Resolved / Completed reports”; its summary
also combines both. There are 19 resolved incidents without a final report. That
is not itself corrupt data: operational response completion and official publication
are different. “Completed” can make those records look administratively finalized.
Use a Completed section with explicit “Response completed” / “Published and closed”
badges or separate counts. Rejected/cancelled records remain separate dispositions.

Sources: [section grouping](C:/Projects/ireport-admin/src/renderer/components/IncidentStatusSections.tsx:43),
[combined count](C:/Projects/ireport-admin/src/main/index.ts:1656).

## Safeguards confirmed by inspection / read-only checks

- Intake responsibility does not automatically select or deploy people/resources.
- Routing checks minimum free capacity and falls back to Admin when no station qualifies.
- New intake and Chief flows do not require acceptance/acknowledgment.
- Individual contribution submission requires verified individual arrival; changing
  the overall incident to In progress does not satisfy that check.
- Normal dispatch checks station ownership, named responders, availability and revision.
- Publication requires the primary lead's submitted report and an expected revision;
  retry operation IDs and publication versions preserve publication history.
- Terminal incident updates automatically release operational teams/resources.
- At inspection: no Closed incident lacked a final report; no terminal incident
  retained an operational team hold; no resolved assistance request retained a held team.
- A completed responder contribution does not by itself remove a live operational
  hold through the newer submission flow. Completed documentation and release remain
  separately represented.

These checks do not certify every installed older build or every manual workflow.
No broad test suite or phone installation was performed for this audit.

## Suggested repair order

1. Server transition authorization and consistent Resolve/completion rules.
2. Compatibility wrapper for the legacy responder completion endpoint.
3. Review/reconcile historical assignments and stale AI-routing rows.
4. Chief reassignment/recovery under changing availability.
5. Canonical filter mapping, arrival presentation and reopen timelines.
6. Reopened publication stages, BFP non-fire templates, lead import selection and
   structured notification status parsing.

Preserve existing database status values, RPC signatures, history, notification IDs
and publication versions while making these repairs.
