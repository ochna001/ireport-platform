# Stage 4 — Admin AI boundary inventory

| Feature | Legacy path/source retained | Stage 4 boundary |
|---|---|---|
| Health | `GET /health` through `ai:checkWorkerHealth` | `ai:v2:checkHealth`; separate v2 URL/key |
| Manual incident reanalysis | `POST /analyze` through `ai:triggerReanalysis` | `POST /v1/admin/incidents/{id}/reanalyze` |
| Saved AI pipeline records | `incident_ai_reports` read-only Admin queries | Retained for compatibility; Agent K v2 writes a minimal resident-safe completion projection after a submitted analysis |
| Call transcript summarization | `POST /call/summarize` | `POST /v1/admin/calls/summarize`; review-required draft |
| Free AI chat | `POST /chat` | Legacy only during compatibility; not sent to Agent K v2 |
| Model configuration | `GET/POST /config` | Legacy/operator-only during compatibility; not sent to Agent K v2 |
| Create incident from reviewed call | Explicit `ai:createIncidentFromCallDraft` database action | Remains explicit, requires a current authorized Supabase session, creates unassigned |
| Advisory triage read | Direct `incident_triage_assessments` read | `GET /v1/admin/incidents/{id}/triage`, with read-only legacy fallback |

## Authority boundary

- Agent K v2 Admin routes require both the main-process service credential and the current human's Supabase bearer session.
- Agent K resolves the user's role, agency and station from Supabase. Request bodies cannot select them.
- Renderer APIs never expose the service credential.
- Reanalysis writes only a versioned advisory triage assessment. Its typed contract has no agency, station, responder, incident status or notification fields. Resident submissions also receive a narrow `incident_ai_reports` projection containing only a safe summary/category/severity; provider output and routing commands are not exposed.
- Call summaries are drafts and contain no assignment recommendation field.
- Creating an incident is a separate click/action after review. The Admin main process revalidates the session and inserts the incident with `agency_type='unknown'`; manual assignment remains authoritative.
- Legacy `/analyze`, `/chat`, `/config` and `/call/summarize` handlers remain available until replacement verification is complete. `AI_WORKER_URL` remains a legacy setting and must not point to Agent K v2 port 8011.
