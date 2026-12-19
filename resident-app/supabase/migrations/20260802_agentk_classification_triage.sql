-- Persist Agent K v2's validated incident classification as advisory triage.
-- This is not an assignment, status, notification, or responder-ownership field.

ALTER TABLE public.incident_triage_assessments
  ADD COLUMN IF NOT EXISTS incident_type TEXT,
  ADD COLUMN IF NOT EXISTS emergency_state TEXT;

COMMENT ON COLUMN public.incident_triage_assessments.incident_type IS
  'Validated model classification for operator review only; never an authoritative agency or status decision.';

COMMENT ON COLUMN public.incident_triage_assessments.emergency_state IS
  'Advisory emergency assessment: confirmed_emergency, possible_emergency, non_emergency, or insufficient_information.';
