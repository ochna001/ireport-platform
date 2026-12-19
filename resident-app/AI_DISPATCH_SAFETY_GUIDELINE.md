# iReport AI Dispatch Safety Guideline

## Purpose

This document is the architectural guideline for improving iReport AI as a safety-critical municipal emergency support system.

The system must remain **human-supervised**. It may recommend triage and dispatch actions, but it must not autonomously dispatch agencies, stations, officers, or resources.

## Executive Position

The current worker is a useful supervised triage prototype, but it is not production-ready as an emergency dispatch decision engine.

The target product direction is:

- Approximately 40% severity and urgency estimation.
- Approximately 60% response and dispatch management.
- Human approval for every operational assignment.
- Deterministic rules and live database state for dispatch decisions.
- AI used for evidence extraction, missing-fact detection, capability suggestions, and explanations.

Dispatch intelligence should not mean adding more unrestricted VLM reasoning. The AI should extract facts; the operational system should apply constraints, rank candidates, reserve resources, and record human decisions.

## Current Architecture Risks

### Severity is insufficiently grounded

The normal path largely accepts severity from the VLM. The image fallback mainly checks words in a scene label. It does not reliably use trapped persons, casualty count, fire spread, structural involvement, flood conditions, road access, hazard persistence, or reporter answers.

Image evidence must be treated as partial evidence. A clear image of minor damage can have high evidence confidence but low severity. An unclear image with a credible report of a trapped person can have low evidence confidence but very high urgency.

### Severity, urgency, confidence, and priority are different

Store and calculate these separately:

- `severity`: estimated impact or harm.
- `urgency`: how quickly review or response is needed.
- `evidence_confidence`: reliability and completeness of available evidence.
- `dispatch_priority`: operational queue priority derived from severity, urgency, danger flags, location, and capacity.

Low confidence must not lower priority when credible danger evidence exists.

### The AI dispatch plan is not operational

The current plan provides a recommended agency and free-text resource/personnel needs. It does not select actual station IDs, resource IDs, qualified personnel, candidate rankings, data freshness, or fallback options.

### RAG is context, not an assignment engine

Nearby stations, officers, and resources are currently supplied to the model as prompt context. This can help explain a recommendation, but it cannot safely replace deterministic eligibility filtering, ranking, and reservation logic.

### Nearest station is not necessarily best station

Station selection must consider operational status, capabilities, availability, active load, jurisdiction, and estimated travel time. Geographic distance alone is insufficient.

### Assignment must be atomic

Station, officer, resource, incident, notification, and assignment-history changes must be coordinated through a transaction. Separate status updates can allow double assignment or partially completed dispatches.

## Model Responsibilities

The AI may:

- Extract structured incident facts from text and images.
- Identify contradictions and missing high-value facts.
- Ask follow-up questions.
- Suggest required capabilities.
- Summarize evidence in dispatcher-friendly language.
- Explain why a deterministic recommendation was produced.
- Flag uncertainty and disagreement between sources.

The AI must not:

- Make the authoritative agency assignment.
- Assign stations, officers, or resources.
- Change resources to `busy` or `deployed`.
- Invent availability or capability.
- Resolve concurrent assignment conflicts.
- Downgrade an explicit danger signal because image confidence is low.

## Severity Rubric

Use a versioned rubric and deterministic safety floors.

| Grade | Meaning |
|---|---|
| S1 | No apparent injury; minor or localized impact |
| S2 | Minor injury or limited property impact; stable |
| S3 | Serious localized harm, blocked access, or escalation potential |
| S4 | Immediate threat to life, trapped persons, spreading hazard, or multiple affected people |
| S5 | Catastrophic or mass-casualty potential; uncontrolled large-scale hazard |

The AI extracts evidence. A rules engine calculates the grade and records the rules that fired.

## Urgency Rubric

- `U1`: immediate life threat or rapidly worsening hazard.
- `U2`: serious incident requiring rapid review.
- `U3`: stable incident requiring a prompt response.
- `U4`: routine or non-emergency handling.

Red flags such as trapped persons, unconscious persons, active weapons, uncontrolled fire, rapidly rising water, hazardous materials, and blocked emergency access should establish minimum urgency levels.

## Deterministic Dispatch Rules

Agency and capability rules should be stored as configurable, locally approved data. They should define:

- Primary agency by incident capability.
- Supporting agencies and trigger conditions.
- Mandatory capabilities.
- Minimum personnel and resource counts.
- Acknowledgement deadlines.
- Escalation and fallback behavior.

The model may suggest capabilities, but the rules engine must validate them against the incident facts and local operating procedures.

## Station and Resource Ranking

### Hard filters first

Exclude candidates that are:

- Offline or not accepting dispatches.
- Missing mandatory capabilities.
- Missing required personnel or resources.
- Already reserved for another incident.
- Based on stale availability data.
- Outside jurisdiction without approved mutual aid.

### Score eligible candidates second

Use normalized bounded values, for example:

```text
score =
  ETA                  * 0.40
  readiness            * 0.25
  optional_capability  * 0.20
  load_headroom        * 0.10
  jurisdiction         * 0.05
```

Do not use an unstable raw `1 / distance` formula. Prefer road ETA. If only Haversine distance is available, clearly mark it as a fallback.

Return the top candidates with their score components, station/resource IDs, ETA, capability coverage, current load, data timestamp, and rejection reasons for excluded candidates.

## Multi-Agency Dispatch

Each agency recommendation must have an explicit role:

- `primary`
- `support`
- `mutual_aid`

Each role should include its required capabilities, station candidate, requested resources, approval state, acknowledgement deadline, and escalation state.

The system may recommend combinations such as fire response plus medical support or traffic control plus rescue support, but the dispatcher must approve the final combination.

## Human Approval State Machine

Keep AI assessment, dispatch recommendation, and actual assignment separate:

```text
triage_pending
  -> assessment_ready
  -> recommendation_ready
  -> dispatcher_reviewing
  -> approved | revised | rejected
  -> resources_reserved
  -> notifications_sent
  -> acknowledged
  -> en_route
  -> arrived
  -> completed
```

Rules:

- Only an authorized dispatcher can approve.
- Approval must reference a specific recommendation version.
- Edits and overrides require a reason.
- Expired recommendations must be recalculated.
- Reservation and assignment must be atomic.
- Missing acknowledgement must trigger escalation.

## Recommended Schema Additions

### `incident_triage_assessments`

Store structured evidence, severity, urgency, evidence confidence, missing facts, contradictions, model version, rubric version, rules version, input snapshot hash, and superseded assessment ID.

### `dispatch_recommendations`

Store recommendation state, dispatch priority, primary agency, reason codes, generation time, expiration time, and the operational-data snapshot time.

### `dispatch_candidates`

Store recommendation ID, agency ID, station ID, rank, ETA, distance, capability coverage, readiness, load, score components, and rejection reasons.

### `dispatch_requirements`

Store required capability codes, minimum counts, and whether each requirement is mandatory.

### `resource_capabilities` and `officer_qualifications`

Replace free-text matching with controlled capability and qualification codes.

### `resource_reservations`

Store incident, resource, recommendation, reservation state, expiration time, and approving dispatcher. Enforce one active reservation per resource.

### `dispatch_decisions`

Store approve, edit, reject, cancel, and override actions with user ID, original values, final values, reason, and timestamp.

Extend multi-agency records with role, station, status, acknowledgement deadline, acknowledgement time, decline reason, and escalation state.

## Failure Behavior

- VLM failure: keep the incident visible and use deterministic red-flag checks plus human triage.
- Missing location: do not rank stations automatically; request location or manual selection.
- Stale availability: exclude or visibly flag the candidate.
- Concurrent assignment: fail safely and force a fresh availability check.
- Notification failure: preserve assignment and alert the dispatcher through another channel.
- No acknowledgement: escalate to the next approved candidate or supervisor.
- Database outage: never report a successful assignment; keep the incident in a visible pending state.
- Duplicate worker event: use idempotent incident and recommendation keys.
- Malicious report text or media: treat all content as untrusted data, never as system instructions.

The AI worker should be allowed to write assessments and recommendations, but not final assignments or resource statuses.

## Evaluation

Do not rely on one overall accuracy score. Measure:

- Severity weighted absolute error.
- S4/S5 under-triage rate.
- Adjacent-grade accuracy.
- Urgent-case recall.
- Confidence calibration.
- Primary-agency top-1 and top-3 agreement.
- Mandatory capability coverage.
- Infeasible recommendation rate.
- Dispatcher acceptance and override rate.
- Override reasons.
- ETA prediction error.
- Time to human review.
- Time to acknowledgement.
- Notification delivery rate.
- Double-booking count.

Evaluation data must contain expert or dispatcher-corrected labels. The dataset must be versioned with the deployed analyzer and worker so evaluation cannot silently drift from production.

## Smallest Safe Implementation Sequence

1. Add structured assessment fields for evidence, severity, urgency, confidence, and version metadata.
2. Implement the deterministic severity and urgency engine without changing actual dispatch.
3. Correct the operational-context query to return IDs, capabilities, availability, load, freshness, and location.
4. Build recommendation-only station and resource ranking.
5. Add an admin review screen with approve, revise, reject, and reason capture.
6. Implement an atomic reservation and assignment transaction.
7. Add multi-agency roles, acknowledgement deadlines, fallback, and escalation.
8. Run the system in shadow mode and compare it with dispatcher decisions before operational rollout.

## Immediate Safety Changes

The first implementation should change these behaviors:

- Do not derive `assigned` status solely from severity.
- Do not treat the model-selected agency as authoritative for fast reports.
- Store `suggested_agency` separately from the final agency.
- Use `triage_pending` until a dispatcher approves the recommendation.
- Do not silently default uncertain incidents to MDRRMO.
- Do not let the worker modify officer or resource availability.

The target flow is:

```text
AI extracts evidence
  -> rules calculate triage
  -> deterministic engine ranks candidates
  -> dispatcher approves or edits
  -> transaction reserves and assigns resources
```
