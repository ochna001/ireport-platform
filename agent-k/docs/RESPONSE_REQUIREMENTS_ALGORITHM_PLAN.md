# Agent K response requirements algorithm — implementation plan

Prepared 9 October 2026. Updated 17 October 2026. Status: starter rules implemented locally as `ak-response-1.0`; not clinically validated. This plan addresses suggested response priority and resource requirements. It does not change existing records or claim to establish hidden injury severity from images.

## 1. Goal and reference basis

For each report, produce an explainable suggestion answering: how promptly should the dispatcher review this report, what response capabilities may be required, and what information remains unknown?

Use structured resident answers, observable media evidence, and a small versioned rule engine. Keep the existing SigLIP2/MLP classifier. MiMo/Gemini extract and explain candidate information; explicit rules determine the new advisory output. The dispatcher retains authority over actual priority, quantities, agency assignment, and dispatch.

The established references support structured questions, high-risk screening, and resource-oriented dispatch. NHS Pathways explicitly describes hierarchical question algorithms [R1]. Maine's public requirements describe caller assessment and selecting the number, nature, and mode of response units [R2]. FPDS supports incident-specific fire questioning [R3]. These references do not supply a universal five-level image severity scale. WHO IITT is a clinical warning-sign reference with a different, facility-based setting [R4].

This is a documented local adaptation, not an implementation of licensed NHS Pathways, MPDS, FPDS, or certified WHO triage. Public descriptions support design principles; exact clinical or resource rules must identify their supporting criterion and any local interpretation. Rules invented for the prototype must be labeled as project rules. Practitioner review is needed before claiming an agency-approved rubric; draft rules can be developed and exercised locally meanwhile.

## 2. Output contract

Add a separate `ResponseRequirementsAssessment`; retain model observations and existing assessment history.

| Field | Meaning |
|---|---|
| `suggested_priority` | `immediate_review`, `urgent_review`, `review_needed`, `routine_review`, or `undetermined` |
| `assessment_state` | `provisional`, `sufficient_for_suggestion`, or `unavailable` |
| `capability_recommendations` | Medical assessment/transport, fire suppression, rescue/extrication, scene security, utility isolation, etc.; each with its reason and evidence |
| `resource_quantities` | Optional quantities from a documented local response template; otherwise null, never inferred from an arbitrary severity number |
| `matched_rules` | Project rule ID/version, supporting reference/section, local rationale, and triggering fact IDs |
| `missing_information` | Unknown facts that could change priority or resources |
| `next_questions` | Ordered question IDs and resident-facing wording |
| `verification_flags` | Conflicting answers, uncertain scene time, replayed media, unsupported claims, and extraction failure |
| `requires_prompt_review` | Ensures unresolved emergency-related reports are not silently placed after routine cases |
| `rules_version`, `input_snapshot_hash`, `created_at` | Reproducibility and update tracking |
| `dispatcher_decision` | Separate authoritative confirmation/override with actor, time, and reason; not model-generated |

Agent K groups reports into **P1 · Review now**, **P2 · Verify quickly**, and **P3 · Routine review**. The two reported-danger outcomes share the P1 · Review now queue priority. Immediate life-safety triggers also request Chief review through the existing workflow. **Needs details** remains unnumbered for unresolved reports and appears ahead of P3 routine work. These are iReport review categories. Staff confirm incident conditions and decide the response.

Do not introduce five resource levels in the first version. Capability types and optional locally defined quantities explain resource needs more directly. A later five-level response-package scheme would need explicit package definitions; it must not be relabeled as clinical severity.

## 3. Fact record and evidence handling

Represent each relevant fact with: ID, incident/scope ID, subject or patient ID where applicable, field, value, source kind, source message/media ID, supporting text span or observation, reported/observed time, and confirmation state.

Boolean fields use `yes`, `no`, `unknown`, or `conflicting`. Unknown is never converted to no. Patient counts can be exact, approximate, or unknown; never invent patients or count the same person twice.

Examples: `patient_conscious`, `breathing_abnormal`, `heavy_bleeding_reported`, `person_trapped`, `active_fire_reported`, `people_exposed`, `active_threat_reported`, `event_current`, `road_blocked`, and `affected_count`. The final starter vocabulary should stay small and cover the initial crash/medical and fire demonstrations.

Extraction boundaries:

- SigLIP2/MLP supplies candidate category signals, not priority or quantities.
- Gemini supplies candidate visible observations. It cannot establish internal injury, vital signs, consciousness, or safe breathing from a still photo of someone standing or lying down.
- MiMo/Gemini extract resident statements with an exact supporting span. They may propose questions but cannot invent rule IDs, quantities, or authoritative facts.
- Keep source types separate. Resident-reported unconsciousness remains reported information, not a visible finding or verified diagnosis.
- A photo that fails to show a reported fact is not necessarily a contradiction. An apparently undamaged vehicle does not refute a reported injury.
- Ambiguous statements such as "wala" need their target resolved. A general question or hypothetical statement must not become an incident fact. Ambiguous negation remains unknown/conflicting and prompts clarification.
- Append corrections with their target fact ID. Explicit corrections supersede that fact; retain previous statements in history. A later vague message does not automatically erase a specific earlier answer.
- Distinguish upload time from event time. A screenshot/replay or uncertain capture time creates a verification flag. It does not automatically make the underlying report false.
- Exclude the current incident and its versions from independent corroboration. Related reports do not alter priority/resource quantities without verified relevance; no automatic merging.

## 4. Algorithm flow

```text
New report / answer / correction / media
                 |
                 v
Build the current report-scoped fact snapshot
                 |
                 v
Validate source references, timing, subjects, and corrections
                 |
                 v
Evaluate all applicable high-risk and capability rules
                 |
         +-------+--------+
         |                |
  High-risk trigger   No high-risk trigger established
         |                |
  Immediate review    Evaluate incident-specific rules;
  + evidence reason   retain unresolved conditions as unknown
         |                |
         +-------+--------+
                 |
Suggest capabilities and identify decisive missing facts
                 |
                 v
Show a provisional advisory and ask the next relevant question
                 |
                 v
Persist versioned result; dispatcher confirms or overrides
```

1. **Assemble a complete snapshot.** Include descriptions, answered questions, corrections, relevant updates, and available media observations for this incident. Reuse existing report-scope protections. Do not assess only the newest message.
2. **Extract and validate facts.** Check every model-extracted fact against a real source ID and supporting span. Unknown or failed extraction remains explicit. Validated source attribution is not a guarantee that a resident statement is objectively true.
3. **Screen for high-risk reported indicators first.** Supported reported unresponsiveness, abnormal breathing, or other explicitly sourced warning signs can trigger immediate operator review. Do not wait for optional photos or a complete questionnaire before displaying that advisory. The specific rule predicates are project adaptations with individual references; the NHS consciousness/breathing screening structure is a foundation [R1], not a complete copied dispatch protocol.
4. **Evaluate relevant category branches.** Categories select additional questions, not fixed severity. Mixed incidents evaluate multiple branches and combine justified capabilities. An unknown category may still contain a clear reported warning sign.
5. **Determine priority from matching rules.** Use the highest applicable review category, preserving its evidence. `routine_review` requires the branch's explicit conditions to be met; absence of a warning sign in a photo is insufficient. If critical facts are missing, retain `undetermined` or the justified provisional category and set prompt-review flags as appropriate.
6. **Recommend capabilities independently.** Select capabilities from the scenario facts. Only recommend an agency/station when grounded in known capability mappings; unknown classification must not default to an agency. Exact unit selection belongs to the dispatcher.
7. **Apply optional local resource templates.** A configured template may propose quantities when its required inputs are known. Otherwise leave quantities null. Multiple capability needs may be fulfilled by the same unit; do not sum them blindly. Availability affects feasible allocation, not whether a capability is needed.
8. **Ask the next unanswered question.** Order questions by high-risk screening, decisive resource needs, then remaining useful context. Ask one concise question or a small related group. Never repeat a resolved answer unless its subject/time is unclear. If the resident cannot answer, retain unknown and seek operator assessment; do not loop indefinitely.
9. **Persist and explain.** Store the input snapshot identity, matched rules, source evidence, recommendation, questions, and model provenance. Explanations are rendered from these records; any model-generated wording must not add new clinical or dispatch claims.
10. **Re-evaluate on new evidence.** Create a new version. Escalations appear immediately as advisory changes. If a newer suggestion decreases priority after a correction, explicitly show the changed fact and unresolved earlier alert until the dispatcher acknowledges it. Never overwrite an existing dispatcher decision automatically.

Collection should not block report submission merely because optional triage questions remain unanswered. Preserve the current resident confirmation and canonical-receipt workflow. Before submission, suggestions are draft advisories; after submission, updates target the existing incident. Immediate review wording never claims that a responder has been dispatched.

## 5. Starter rule matrix

The IDs below are Agent K prototype identifiers. They are not official protocol codes. Conditions require correctly attributed incident facts; hypotheses and missing information do not count as confirmed negatives.

| Project rule | Trigger | Proposed output | Basis and limitation |
|---|---|---|---|
| AK-MED-01 | Resident reports an unresponsive patient or abnormal breathing | Immediate dispatcher review; medical-response capability consideration; retain the exact report | Consciousness/breathing screening [R1, R2]; operator-review adaptation, not automatic clinical diagnosis |
| AK-CRASH-01 | Crash is reported but occupant condition is unknown | Provisional/undetermined priority; ask about patient condition and entrapment; prompt operator review | Complaint-specific trauma questions [R2]; unknown is not routine |
| AK-FIRE-01 | Current fire is reported, with people reportedly trapped or exposed | Immediate review; fire/rescue capability consideration; request missing location/exposure details | Fire question structure [R3]; exact response package is local, not inferred from the source overview |
| AK-FIRE-02 | Media depicts smoke/flames but event time or report intent is unknown | Flag currentness uncertainty; ask whether happening now and whether people are at risk; preserve fire capability as provisional if warranted | Visual-adjunct rationale [R6]; project handling of uncertain media |
| AK-FIRE-04 | An accepted attachment depicts a substantial fire near structures, including on a photo-only report | P2 · Verify quickly. Ask about entrapment and current fire at the reported location, then injuries and other missing details | Local review threshold informed by BFP and Philippine fire intake guidance [R7, R8] |
| AK-CRASH-02, AK-FLOOD-02, AK-GEO-02, AK-UTILITY-02, AK-VESSEL-02, AK-MED-03 | Accepted attachment depicts severe crash, major flooding, landslide/collapse, downed/sparking utility hazard, overturned/sinking vessel, or collapsed/bleeding person (`ak-response-1.6`) | P2 · Verify quickly. Ask life-safety screening questions first without inventing capabilities or clearing unconfirmed danger | Local project provisional media rules; non-live/credibility-flagged media stays unescalated |
| AK-UTILITY-01 | Fire and electrical equipment involvement are supported by report/observations | Add utility-isolation capability consideration alongside existing fire recommendations | Project resource rule requiring local review; [R3] supports asking about scene hazards, not this exact predicate |
| AK-MECH-01 | Resident explicitly requests mechanical assistance, with injury/exposure screening answered and no supported unresolved emergency concern | Routine-review suggestion for that assistance request; relevant service referral, no invented emergency unit count | Project-specific rule; a visually normal vehicle alone never satisfies it |
| AK-UNKNOWN-01 | Intent, patient condition, scene identity, or extraction remains materially unresolved | Undetermined/provisional assessment, targeted question, prompt operator review when emergency concern exists | Project uncertainty rule informed by limitations of visual assessment [R5] |

Do not claim comprehensive clinical triage coverage from this starter matrix. Flood, structural damage, obstruction, and active-threat branches remain visible to operators but return provisional/undetermined recommendations until their explicit question/rule sets are added. A mixed crash/fire incident must still trigger available applicable rules.

## 6. Example for the defense

Same motorcycle photo; different resident information:

| Evidence | Algorithm behavior |
|---|---|
| Motorcycle appears fallen; rider condition not supplied | Crash candidate; rider condition unknown; ask a consciousness/breathing question. No low-priority conclusion from vehicle appearance. |
| Resident says the rider is unconscious | Match AK-MED-01; show immediate review and the resident statement as the reason. Suggest medical-response capability for dispatcher confirmation. |
| Resident also reports someone trapped | Evaluate the rescue branch/capability rule once defined; add rescue/extrication consideration without inventing a vehicle count. |
| Resident corrects that the photo is old and the current request is a flat tire | Append the targeted correction, re-evaluate the actual request and outstanding screening answers; show the changed advisory and keep prior assessment history. |

The demonstration should show the fact, matched rule, reference, missing information, and dispatcher decision. It demonstrates traceable algorithm behavior; it does not establish accuracy on real patients.

## 7. Smallest implementation surface

1. Add the new contracts and a pure `response_requirements.py` evaluator alongside the existing core. Define a small static rule table; no new services or retrieval database are needed for v1.
2. Extend worker extraction to return source-linked structured facts. Keep normal vision/classification and narrative assessment evidence. The coordinator validates extracted facts and invokes the deterministic evaluator even if optional narrative synthesis fails.
3. Attach the new result in the adapter/normalization flow after evidence is available. Evaluate known resident facts when a provider fails. If those facts are unavailable too, return explicit unavailable/undetermined, preserving report delivery.
4. Update the existing versioned assessment persistence and retrieval. Store the full new result in evidence with rules/input version metadata; expose it to Admin. Both coordinator and admin re-analysis writers must preserve existing full assessment/photo history. Carry forward a response recommendation as current guidance only when its input identity still matches; otherwise show it as stale until re-evaluated.
5. Update Admin's assessment display with suggested priority, capability recommendations, known/unknown facts, reasons, and confirmation/override. Continue using existing assignment controls; the advisory must not assign units or change incident workflow status.
6. Update thin-column projection to use the new engine's explicit priority mapping, not model severity or incident-category fallback. The current `_assessment_triage_columns` derives some priority values from severity, and `_advisory_priority` has category-based defaults; both paths need a focused review for this change. Keep old historical severity values clearly labeled legacy. Do not silently redefine `ai_severity` as resource requirements.

During transition, existing contracts require an integer severity. A compatibility value of zero must be treated as unknown and persist as null where appropriate; it must not re-enable the old category fallback. Map the new review labels to existing urgency vocabulary only through a documented adapter, keeping the richer response record authoritative for the advisory UI. Legacy consumer behavior needs one focused compatibility check.

Implementation sequence: contracts and pure rules -> source-linked extraction and question selection -> persistence/API -> Admin display/confirmation -> local resident/Admin experiments. Existing submission, scope, provenance, stale-result, and idempotency boundaries remain.

## 8. Focused evaluation

Use a small fixture set covering: motorcycle hidden injury, unknown patient condition, repeated answered question, targeted correction, ambiguous negation, replayed screenshot, text-only report, mixed fire/crash, multiple patients without double counting, own-reference duplicate, provider failure, and dispatcher override.

Assertions: exact fact/rule references; unknown never treated as no; no automatic low priority from a normal-looking image; no duplicate corroboration from self/history; no repeated resolved question; no unsupported quantities; corrected recommendations versioned; manual decisions preserved.

Then exercise real MiMo/Gemini locally on these scenarios and inspect resident/Admin behavior. Report rule-evaluator performance separately from fact-extraction performance. An evaluator can be correct while model extraction supplies a wrong fact.

For documentation, evaluate 20–30 held-out scenario reports including urgent, routine, uncertain, and misleading-photo cases. Synthetic scenarios are valid for functional checks but must be labeled synthetic. Use independent practitioner annotations for claims about prioritization quality; without them, report traceability and functional results rather than clinical accuracy. Measure missed high-risk flags, unnecessary escalations, unresolved cases, extraction errors, and resource-suggestion agreement separately. The earlier 30-record audit is a development baseline, not expert severity ground truth.

## 9. Documentation references

All web references accessed 9 October 2026. Separate established operational frameworks (R1–R4) from research evidence (R5–R6). Source descriptions are paraphrased; no licensed protocol scripts are reproduced.

**R1 — NHS England Digital. (2023, June 22; page last-edited date). _How it works: NHS Pathways._**

https://digital.nhs.uk/services/nhs-pathways/how-it-works

Use: hierarchical questioning, symptom-oriented assessment, early life-threatening screening, and clinical escalation for complex cases. Limit: the public overview is not the complete algorithm, and Agent K does not implement licensed NHS Pathways endpoints.

**R2 — Maine Board of Emergency Medical Services & Emergency Services Communications Bureau. _Emergency Medical Dispatch Priority Reference System._ Public PDF filename dated 2023-03-10.**

https://www.maine.gov/ems/sites/maine.gov.ems/files/inline-files/EMD-Priority-Reference-System-20230310.pdf

Use: Section II.2, categorical questions, consciousness/breathing, complaint-specific trauma assessment, and selection of response number/nature/mode; documentation and review principles. Limit: this is a jurisdictional requirements document referencing approved MPDS, not the full MPDS decision cards or a Philippine standard.

**R3 — Priority Dispatch Corp. (2024, December 4). _Fire Department Calltaking Systems: Full Guide._**

https://www.prioritydispatch.net/en/blog/fire-department-calltaking-systems

Use: incident-specific fire questions about location, immediate danger, people/structures at risk, and scene hazards; resource-oriented response. Limit: vendor explanation of FPDS, not independent effectiveness validation or a complete rulebook. Do not reproduce licensed codes or claim FPDS compliance. Companion product description: https://www.prioritydispatch.net/en/proqa

**R4 — World Health Organization. (n.d.). _Interagency Integrated Triage Tool._ Developed with ICRC and MSF.**

https://www.who.int/tools/triage

Use: clinical reference for explicit high-risk signs and the distinction between acuity categories. Limit: intended for facility-based emergency-unit triage; three-color categories cannot be directly assigned to photographs or treated as Agent K's review labels. Do not implement measurements that the resident/media cannot supply.

**R5 — Adhipradhana, M. S., Javanmardi, E., Bao, N., & Tsukada, M. (2026, July 25). _DispatchRAG: Grounding Emergency Dispatch Decisions in Real-World Protocols from Traffic Accident Video._ arXiv:2607.23132v1.**

https://arxiv.org/abs/2607.23132

Use: research precedent for separating perception from rule-grounded reasoning and retaining evidence/rule justifications. Limit: preprint, Japanese-context traffic-video benchmark; authors report some under-triage and missed off-camera casualties. It is not clinical validation of Agent K. RAG is optional future research, not required for the first small rule engine.

**R6 — Gude, M. F., Valentin, J. B., Meisner-Jensen, M., et al. (2025). _Video Streaming or Telephone Communication During Emergency Medical Services Dispatch Calls: A Cluster Randomized Clinical Trial._ JAMA Network Open, 8(7), e2519020. https://doi.org/10.1001/jamanetworkopen.2025.19020**

https://jamanetwork.com/journals/jamanetworkopen/fullarticle/2835842

Use: evidence for video as an adjunct to human telephone dispatch assessment. Limit: Danish single-center trial of trained dispatchers; not AI-only assessment, not static-image severity classification, and not validation of this algorithm.

**R7 — Bureau of Fire Protection. _Fire Safety for Young Adults_, Module 5, “Alarm, Alert 911.”**

The BFP guide asks callers to provide what is burning, the location and landmarks, how many people are injured or trapped, and a name and callback number. [BFP fire safety guide](https://bfp.gov.ph/wp-content/uploads/2024/08/Volume-3-Fire-Safety-for-Young-Adults.pdf)

**R8 — City Government of Mandaluyong. _Disaster Risk Reduction Management Department Case Information Sheet_.**

The fire intake fields cover fire type, whether it is ongoing, and injured or trapped victims, alongside incident location and caller contact details. Agent K uses these fields to guide follow-up. Its provisional review threshold is an iReport rule. [Mandaluyong fire intake checklist](https://mandaluyong.gov.ph/dpo-dps-city-disaster-risk-reduction-management-department/)

Suggested methodology wording: "Agent K uses a protocol-informed, rule-based response assessment combining resident-reported facts and visual observations. The design draws on structured emergency dispatch assessment and clinical warning-sign references. It produces traceable priority and capability suggestions for dispatcher confirmation. The project-specific adaptation is evaluated separately from the established source systems."


## Implementation record — 17 October 2026

The starter implementation lives in `src/agent_k_core/response_requirements.py`.
Its current contract uses `priority` (the planned suggested_priority),
`capabilities` with nullable `quantity`, source-linked `facts`, `matched_rules`,
`next_questions`, verification flags, a rules version, and an input snapshot hash.
The worker boundary extracts explicit English/Filipino phrases and accepts
schema-checked, exact-quote model proposals from resident sources. Model negatives
cannot establish routine screening. Bicol interpretation remains model-assisted
and has not been independently evaluated. Image observations alone cannot confirm
consciousness, breathing, injury absence, or currentness.

Implemented public-reference adaptations:
- AK-MED-01: resident-reported unconsciousness, abnormal breathing or severe bleeding;
  immediate dispatcher review and EMS capability. NHS Pathways high-risk questioning
  [R1], Maine EMD consciousness/breathing/resource assessment principles [R2],
  and WHO IITT adult warning signs [R4] (unresponsive, respiratory distress, heavy
  bleeding). WHO is a facility-based reference used only for warning-sign design;
  its clinical triage categories and age criteria are not implemented here.
  These are project review thresholds, not licensed clinical dispatch determinants.
- AK-FIRE-01/03: current reported fire, with a higher review flag for reported people
  at risk or entrapment; fire/rescue capabilities. FPDS public overview [R3].
- AK-FIRE-04 gives a P2 · Verify quickly priority when a substantial fire near structures is visible. In `ak-response-1.6`, AK-CRASH-02, AK-FLOOD-02, AK-GEO-02, AK-UTILITY-02, AK-VESSEL-02, and AK-MED-03 extend the same provisional P2 · Verify quickly priority to severe road crash, flood, landslide/structural collapse, utility/obstruction hazard, vessel distress, and visible severe medical emergency media. An accepted attachment can trigger these on its own. Known media timing or credibility problems keep the image-based assessment unresolved. The dispatcher confirms current conditions, who is affected, and what response is needed. [R7, R8]
- AK-FIRE-02, AK-CRASH-01, AK-UNKNOWN-01: category-only evidence remains undetermined;
  request the missing scene/patient information. Project uncertainty safeguards.
- AK-MED-02, AK-RESCUE-01, AK-UTILITY-01, AK-THREAT-01, AK-HAZARD-01 and
  AK-MECH-01: explicitly labeled local project rules for reported injury, entrapment,
  electrical involvement, ongoing violence, current danger, and screened mechanical
  assistance. These additional mappings require practitioner validation.

Reanalysis reads resident-authored incident messages and resident/citizen updates
for the authorized incident. Dispatcher messages and related incidents are excluded
from this assertion corpus. Chat does not automatically invoke AI on every message;
use Admin reanalysis after updates. Chat media is included in Admin reanalysis.
Unreadable evidence history is flagged and cannot establish routine priority.
Corrections retain original sourced statements; opposite answers produce a conflict,
with explicit earlier warning signs retained rather than silently downgraded.
A separate dispatcher cleared-alert/acknowledgement workflow is not implemented.

New assessments replace model severity/urgency and category-based priority defaults
with rule-derived advisory review priority. Clinical severity is not estimated;
existing nullable severity columns remain null. U1–U4 compatibility codes are used
only for review ordering. Quantities stay null because no approved local resource
matrix was supplied. New rule assessments do not generate executable Admin station,
personnel, resource, or status plans. The dispatcher uses manual controls.

Full rule output is versioned inside the existing assessment JSON, retrieved by the
existing assessment endpoints, and shown in Admin/responder projections. Admin's
stored-data fallback also projects it. Thin carry-forward writes retain historical
reasoning but mark old response requirements stale, suppressing them as a current
rule result. Existing records are not bulk reanalyzed or rewritten.

Rule follow-up questions remain visible in assessment/chat views and do not block
submission in the old clarification pipeline. Explicit warning signs still reach
the rule evaluator if text/contextual model calls fail.

Verification includes synthetic scenarios (behavioral fixtures, not independent
clinical accuracy labels), worker fallback and grounding checks, persistence and
round-trip checks, plus two real configured-provider experiments. Both live calls
completed through Gemini 3.1 Flash Lite fallback: a Filipino unconscious-rider report
triggered immediate review with EMS capability; a hypothetical question yielded no
incident facts and undetermined priority. No incident was submitted by these probes.
This is not evidence of certified triage accuracy, calibrated model confidence,
complete emergency coverage, or agency-approved dispatch quantities.

Validation snapshot: 42 focused response-rule/grounding checks (including the final
resident-view contradiction regression), 6 Admin checks, and the Admin build.
The broader backend run completed with 481 passing, 5 live checks deselected, and
2 failures in unchanged media-content-type wording and deferred-draft correction
expectations. The final resident-projection change was checked separately against
response, repository, display, and worker-adapter tests. A full Admin TypeScript
check also reports existing workspace errors outside this algorithm (test setup,
account settings, calls DTO, status sections and legacy assessment DTO casting).
No release artifact, bulk backfill, or dispatcher decision was created.
