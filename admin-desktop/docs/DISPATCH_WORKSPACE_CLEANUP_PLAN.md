# Dispatch workspace cleanup plan

Requested 17 October 2026. The role-label rename and workspace cleanup are now
implemented on `codex/dispatch-workspace-cleanup`. The pre-cleanup design is saved
in the local source archive and compiled preview under `C:\Projects\_backups`.
Windows installer assembly stalled; the preserved preview uses the existing local
Electron runtime. No older release package was overwritten.

Daily navigation now focuses on Dashboard, Incidents, and Stations & Resources.
Notifications and connection/queue status are in the header. Records, Management,
and Maintenance form the secondary navigation. Maintenance and global audit routes
retain the Main Dispatcher restriction, including when opened directly.

Incident review uses Overview, Conversation, Response, Coordination and Final
Report. One advisory exposes the current response requirements; evidence, model
reasoning, legacy impact estimates and assessment versions are expandable.
Duplicate hidden headers, maps, and reporter panels were removed. Station
availability is the default directory view; setup controls use `?mode=manage`.
Bulk account tools, debug mode, sync configuration, backup exports and About moved
to Maintenance. Regular settings retain alerts, display and account access; resets
affect only the settings in the current view.

## Terminology

- Main Dispatcher: central oversight, fallback intake, cross-agency coordination,
  and exceptional interventions.
- Desk Officer: the station's intake and dispatch operator.
- Agency Chief: agency oversight and authorized station management.
- Field Responder: personnel assigned to respond on scene.

The stored `Admin` role, PIN login keys, audit identity, and permission checks stay
compatible. The desktop product is labeled iReport Dispatch. Role labels do not
grant or remove authority.

## Daily workflow

Use this sequence to decide what deserves primary screen space:
incoming report → desk accepts intake → resident clarification → response decision
→ named responders and resources assigned → progress and collaboration → final
report and resolution.

Retain the Pending / Responder assigned / Resolved sections at 40 / 40 / 20.
Make waiting desk acceptance and transfer requests easy to identify within Pending.
The main dispatcher sees the overall queue; station desks see their authorized
incoming and owned work. Keep a main-dispatcher view for reports without an eligible
desk or usable location.

## Proposed changes

| Current area | Proposed treatment | Reason |
| --- | --- | --- |
| Dashboard, Incidents, notifications, map | Keep prominent | Current workload, incoming work, and coordination |
| Incident intake, Conversation, assignments, transfers, supporting teams | Keep one action path with clear next step | These are the operational workflow |
| Separate AI Analysis navigation | Move to Maintenance / AI review; retain authorized access | Records, manual analysis, pipeline logs, and weekly model monitoring compete with dispatch work |
| Agent K assessment in an incident | Keep one compact advisory: reported conditions, priority, capabilities, uncertainty, follow-up questions | Supports a dispatcher decision |
| Repeated Agent K summaries and assessment side panels | Consolidate into that advisory | IncidentDetail currently repeats overview, quick-summary, decision-context, and detailed assessment content |
| Legacy severity / estimated-impact badges | Remove from daily operational summaries; preserve historical assessments under details with their provenance | Image appearance cannot establish clinical severity; current rules produce response priority |
| Rule codes, fact/source IDs, snapshot hashes, protocol links, detailed photo reasoning | Collapse under Evidence / assessment details | Keep the explanation retrievable without filling the main workflow |
| Nearby-unit ETA | Hide the current `max(3, round(distance × 4))` value from operational decisions, or explicitly identify it as an unverified distance-based estimate | This is not live responder arrival time; implement a dispatcher-entered ETA or travel estimate separately |
| Incident Management tab | Rename to Response; retain assignments, resources, progress and required handover controls | Makes its purpose clearer |
| Backups tab | Rename to Coordination; present desk transfer, agency collaboration and supporting teams as distinct actions | Transfer of responsibility differs from requesting help |
| Agencies and Users | Keep responder/resource availability accessible; place agency setup, account creation and agency reassignment in Management | Operators need available teams more often than configuration |
| Reports & Analytics | Keep as secondary navigation, with resolved records and exports | Necessary reporting, lower priority during intake |
| Activity Logs | Keep incident timeline visible; move global audit search to secondary Management navigation | Accountability stays accessible without dominating daily work |
| Bulk officer resets, release-all assignments, permanent account deletion | Move to restricted Maintenance with the existing confirmations and authorization | Exceptional actions are already mixed into Settings via AccountMaintenanceSettings |
| Technical settings | Move debug mode, sync interval and implementation/build details to Maintenance / About | Routine settings should focus on alerts, display, session identity and account access |
| Sync health and failed actions | Keep a small visible connection/sync indicator and retry path | Hiding technical controls must not hide unsent changes or a failed intake acceptance |
| Rejected, cancelled and older resolved reports | Keep searchable in history and explicit status views | Preserve records while the default view focuses on active work |

Call features are outside this cleanup's scope.

## Implementation order

1. Group secondary navigation into Management and Maintenance. Keep direct routes
   working for authorized users, and verify route guards as well as hidden links.
2. Simplify IncidentDetail to one advisory and one next-action area. Rename Response
   and Coordination tabs without changing stored status values or assignment rules.
3. Move exceptional tools and technical settings. Keep connection failures visible.

Start by hiding and regrouping existing components. Remove duplicated rendering
only after the retained view exposes the same required evidence and actions.
Keep history, assessments, APIs and operational functionality. Do not change role
permissions as a side effect of rearranging menus.

## Focused verification when implementing cleanup

IncidentDetail tests now verify one advisory, expandable evidence and version
history, resident attachment history, human conversation, renamed response and
coordination tabs, explicit reanalysis, rejected reports and the empty state.
Workspace tests cover grouped navigation, direct-route maintenance access,
separation of personal settings from exceptional tools, and failed sync retries.

Verification: 28 focused tests pass across the workspace, incident review, intake,
response-requirement and incident-list checks. The Electron production build and
scoped whitespace check pass. The full TypeScript check retains the previously
known errors in the conversation test, shared test setup, account maintenance,
incident-section typing, Calls DTO, and assessment DTO conversion.

Original-design recovery paths:

- Source archive: `C:\Projects\_backups\ireport-admin-current-design-1.3.17-20261017-230337.zip`.
- Compiled local preview: `C:\Projects\_backups\ireport-admin-current-design-1.3.17\Launch-current-design.bat`.

The preview's application files are frozen, but it uses the existing project
Electron runtime and dependencies. It is not a standalone installer. No commit or
push was made; use the source archive to recover the exact pre-cleanup working
files, including source that was uncommitted before the branch was created.

- Main Dispatcher can inspect all intake; a station desk can access incoming and
  owned reports, accept, chat, dispatch, transfer and collaborate within its scope.
- A transfer keeps the original owner responsible until acceptance.
- Responder assigned still requires named responders; routing and desk acceptance
  remain Pending.
- New resident information can still trigger an explicit reanalysis; historical
  evidence and assessment reasoning remain available.
- Connection failures and unconfirmed server actions remain visible.
- Maintenance routes enforce their intended permissions when opened directly.
- Final reporting, reopening and historical search remain reachable.
