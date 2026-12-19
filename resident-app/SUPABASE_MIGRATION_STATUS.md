# Supabase Migration Status

## Deployment Status

The admin migration set has been applied to the configured remote Supabase project and verified read-only:

- `supabase/migrations/20260722_structured_triage_assessments.sql`
- `C:\Projects\ireport-admin\supabase\migrations\20260722_structured_triage_assessments.sql`
- `C:\Projects\ireport-admin\supabase\migrations\20260723_operational_context_v2.sql`
- `C:\Projects\ireport-admin\supabase\migrations\20260724_dispatch_recommendations_and_reservations.sql`

## What It Adds

- `incident_triage_assessments` table
- Identifier-rich operational context RPC
- Dispatch recommendation, candidate, requirement, decision, and reservation tables
- Human-approved atomic dispatch reservation RPC
- Versioned severity, urgency, confidence, and dispatch priority
- Structured evidence, missing facts, contradictions, and triggered rules
- Assessment history and current-assessment protection
- Restrictive RLS for internal AI evidence

## Deployment Checklist

- [x] Apply the admin migration set through the local Supabase MCP bridge.
- [x] Apply only the admin copy as canonical for the shared database.
- [x] Verify the tables, indexes, and RPCs exist in the target project.
- [x] Verify dispatcher-read RLS policies exist.
- [ ] Verify the AI service role can insert a real assessment.
- [ ] Verify resident clients cannot select assessment rows using a live client session.
- [ ] Run an insert/read smoke test using a non-production incident.
- [ ] Deploy/restart the worker with the structured-assessment integration.

Do not treat the migration as deployed until the remote project has been verified.
