-- Keep the local capstone workflow authoritative at the database boundary.
-- A resolved incident remains editable for documentation; only a successful
-- reviewed publication can make it closed.

ALTER TABLE public.final_report_drafts
  ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS published_at timestamptz,
  ADD COLUMN IF NOT EXISTS published_by_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.final_report_drafts
  DROP CONSTRAINT IF EXISTS final_report_drafts_status_check;
ALTER TABLE public.final_report_drafts
  ADD CONSTRAINT final_report_drafts_status_check
  CHECK (status IN ('draft', 'ready_for_review', 'published'));

ALTER TABLE public.final_reports
  ADD COLUMN IF NOT EXISTS publish_operation_id uuid,
  ADD COLUMN IF NOT EXISTS publication_override_reason text;

CREATE UNIQUE INDEX IF NOT EXISTS final_reports_publish_operation_id_uidx
  ON public.final_reports(publish_operation_id)
  WHERE publish_operation_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.incident_station_assignments (
  id bigserial PRIMARY KEY,
  incident_id uuid NOT NULL REFERENCES public.incidents(id) ON DELETE CASCADE,
  station_id integer NOT NULL REFERENCES public.agency_stations(id),
  agency_id integer NOT NULL REFERENCES public.agencies(id),
  role text NOT NULL CHECK (role IN ('lead', 'supporting')),
  status text NOT NULL DEFAULT 'assigned'
    CHECK (status IN ('pending', 'accepted', 'assigned', 'in_progress', 'completed', 'released')),
  assigned_officer_ids uuid[] NOT NULL DEFAULT '{}',
  completed_officer_ids uuid[] NOT NULL DEFAULT '{}',
  assigned_resource_ids integer[] NOT NULL DEFAULT '{}',
  backup_request_id bigint REFERENCES public.backup_requests(id) ON DELETE SET NULL,
  revision integer NOT NULL DEFAULT 1,
  requested_at timestamptz,
  accepted_at timestamptz,
  dispatched_at timestamptz,
  completed_at timestamptz,
  responder_latitude numeric(10, 8),
  responder_longitude numeric(11, 8),
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (incident_id, station_id),
  UNIQUE (backup_request_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS incident_station_assignments_one_lead_uidx
  ON public.incident_station_assignments(incident_id)
  WHERE role = 'lead' AND status <> 'released';
CREATE INDEX IF NOT EXISTS incident_station_assignments_officers_idx
  ON public.incident_station_assignments USING gin(assigned_officer_ids);
CREATE INDEX IF NOT EXISTS incident_station_assignments_active_idx
  ON public.incident_station_assignments(incident_id, status)
  WHERE status IN ('accepted', 'assigned', 'in_progress');

CREATE TABLE IF NOT EXISTS public.incident_assignment_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES public.incidents(id) ON DELETE CASCADE,
  station_assignment_id bigint REFERENCES public.incident_station_assignments(id) ON DELETE SET NULL,
  action text NOT NULL,
  before_state jsonb,
  after_state jsonb NOT NULL,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  from_status text,
  to_status text,
  previous_station_id integer,
  new_station_id integer,
  previous_officer_ids uuid[] NOT NULL DEFAULT '{}',
  new_officer_ids uuid[] NOT NULL DEFAULT '{}',
  previous_resource_ids integer[] NOT NULL DEFAULT '{}',
  new_resource_ids integer[] NOT NULL DEFAULT '{}',
  agency_ids integer[] NOT NULL DEFAULT '{}',
  reason text,
  changed_by uuid REFERENCES public.profiles(id),
  changed_by_label text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Upgrade the existing UUID-based history table without replacing its rows or
-- legacy columns. Both the old Admin reader and station workflow use this table.
ALTER TABLE public.incident_assignment_history
  ADD COLUMN IF NOT EXISTS station_assignment_id bigint REFERENCES public.incident_station_assignments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS action text,
  ADD COLUMN IF NOT EXISTS before_state jsonb,
  ADD COLUMN IF NOT EXISTS after_state jsonb,
  ADD COLUMN IF NOT EXISTS actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL;
UPDATE public.incident_assignment_history SET
  action = COALESCE(action, reason, 'legacy_assignment_changed'),
  before_state = COALESCE(before_state, jsonb_build_object('status', from_status, 'station_id', previous_station_id,
    'assigned_officer_ids', previous_officer_ids, 'assigned_resource_ids', previous_resource_ids)),
  after_state = COALESCE(after_state, jsonb_build_object('status', to_status, 'station_id', new_station_id,
    'assigned_officer_ids', new_officer_ids, 'assigned_resource_ids', new_resource_ids)),
  actor_id = COALESCE(actor_id, changed_by)
WHERE action IS NULL OR after_state IS NULL;
ALTER TABLE public.incident_assignment_history
  ALTER COLUMN action SET NOT NULL,
  ALTER COLUMN after_state SET NOT NULL;

CREATE OR REPLACE FUNCTION public.workflow_fill_assignment_history_compat()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.action := COALESCE(NEW.action, NEW.reason, 'legacy_assignment_changed');
  NEW.from_status := COALESCE(NEW.from_status, NEW.before_state->>'status');
  NEW.previous_station_id := COALESCE(NEW.previous_station_id,
    (COALESCE(NEW.before_state->>'station_id', NEW.before_state->>'assigned_station_id'))::integer);
  NEW.new_station_id := COALESCE(NEW.new_station_id,
    (COALESCE(NEW.after_state->>'station_id', NEW.after_state->>'assigned_station_id'))::integer);
  IF jsonb_typeof(NEW.before_state->'assigned_officer_ids') = 'array' THEN
    NEW.previous_officer_ids := ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(NEW.before_state->'assigned_officer_ids'));
  END IF;
  IF jsonb_typeof(NEW.after_state->'assigned_officer_ids') = 'array' THEN
    NEW.new_officer_ids := ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(NEW.after_state->'assigned_officer_ids'));
  END IF;
  IF jsonb_typeof(NEW.before_state->'assigned_resource_ids') = 'array' THEN
    NEW.previous_resource_ids := ARRAY(SELECT value::integer FROM jsonb_array_elements_text(NEW.before_state->'assigned_resource_ids'));
  END IF;
  IF jsonb_typeof(NEW.after_state->'assigned_resource_ids') = 'array' THEN
    NEW.new_resource_ids := ARRAY(SELECT value::integer FROM jsonb_array_elements_text(NEW.after_state->'assigned_resource_ids'));
  END IF;
  NEW.to_status := COALESCE(NEW.to_status, NEW.after_state->>'status',
    (SELECT status FROM public.incidents WHERE id = NEW.incident_id));
  NEW.reason := COALESCE(NEW.reason, NEW.action);
  NEW.changed_by := COALESCE(NEW.changed_by, NEW.actor_id);
  NEW.actor_id := COALESCE(NEW.actor_id, NEW.changed_by);
  NEW.before_state := COALESCE(NEW.before_state, jsonb_build_object('status', NEW.from_status,
    'station_id', NEW.previous_station_id, 'assigned_officer_ids', NEW.previous_officer_ids,
    'assigned_resource_ids', NEW.previous_resource_ids));
  NEW.after_state := COALESCE(NEW.after_state, jsonb_build_object('status', NEW.to_status,
    'station_id', NEW.new_station_id, 'assigned_officer_ids', NEW.new_officer_ids,
    'assigned_resource_ids', NEW.new_resource_ids));
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS workflow_assignment_history_compat ON public.incident_assignment_history;
CREATE TRIGGER workflow_assignment_history_compat BEFORE INSERT ON public.incident_assignment_history
FOR EACH ROW EXECUTE FUNCTION public.workflow_fill_assignment_history_compat();

ALTER TABLE public.incidents
  ADD COLUMN IF NOT EXISTS responder_latitude numeric(10, 8),
  ADD COLUMN IF NOT EXISTS responder_longitude numeric(11, 8);

ALTER TABLE public.backup_requests
  ADD COLUMN IF NOT EXISTS request_key text,
  ADD COLUMN IF NOT EXISTS request_details jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS routing_state text NOT NULL DEFAULT 'dispatcher_queue'
    CHECK (routing_state IN ('dispatcher_queue', 'station_selected', 'accepted', 'dispatched')),
  ADD COLUMN IF NOT EXISTS dispatch_assignment_id bigint
    REFERENCES public.incident_station_assignments(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS backup_requests_request_key_uidx
  ON public.backup_requests(request_key)
  WHERE request_key IS NOT NULL;
-- Several stations may support one incident at the same time.
DROP INDEX IF EXISTS public.uniq_backup_requests_active_per_incident;
CREATE INDEX IF NOT EXISTS backup_requests_incident_status_idx
  ON public.backup_requests(incident_id, status);

ALTER TABLE public.unit_reports
  ADD COLUMN IF NOT EXISTS submission_key text,
  ADD COLUMN IF NOT EXISTS station_assignment_id bigint
    REFERENCES public.incident_station_assignments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS submitted_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS unit_reports_submission_key_uidx
  ON public.unit_reports(submission_key)
  WHERE submission_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.responder_report_drafts (
  id bigserial PRIMARY KEY,
  incident_id uuid NOT NULL REFERENCES public.incidents(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  agency_type text NOT NULL,
  draft_details jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ready_for_review')),
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (incident_id, author_id, agency_type)
);

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS event_key text;
-- Earlier notification writers left duplicate non-null keys. Preserve every
-- notification, keeping the oldest key canonical and tagging later duplicates.
WITH keyed AS (
  SELECT id, row_number() OVER (PARTITION BY event_key ORDER BY created_at, id) AS ordinal
  FROM public.notifications WHERE event_key IS NOT NULL
)
UPDATE public.notifications n SET event_key = n.event_key || ':legacy-duplicate:' || n.id::text
FROM keyed k WHERE k.id = n.id AND k.ordinal > 1;
CREATE UNIQUE INDEX IF NOT EXISTS notifications_event_key_uidx
  ON public.notifications(event_key)
  WHERE event_key IS NOT NULL;

-- Keep the legacy insert trigger, but make its dispatcher notifications
-- idempotent for both new keyed requests and older requests without a key.
CREATE OR REPLACE FUNCTION public.notify_on_backup_request_create()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_requester_name text;
  v_address text;
  v_short_id text := upper(left(NEW.incident_id::text, 8));
BEGIN
  SELECT COALESCE(p.display_name, 'Field Officer') INTO v_requester_name
    FROM public.profiles p WHERE p.id = NEW.requested_by;
  SELECT COALESCE(i.location_address, 'Unknown location') INTO v_address
    FROM public.incidents i WHERE i.id = NEW.incident_id;

  INSERT INTO public.notifications(
    recipient_id, incident_id, title, body, event_key, is_read, created_at
  )
  SELECT p.id, NEW.incident_id, 'Backup Request',
    v_requester_name || ' requested backup for incident #' || v_short_id || ' at ' || v_address || '.',
    'backup-request:' || COALESCE(NEW.request_key, NEW.id::text) || ':dispatcher:' || p.id::text,
    false, now()
  FROM public.profiles p
  WHERE (p.email = 'pin-admin@system.ireport.local' OR p.role = 'Admin'
    OR (p.agency_id = NEW.requested_agency_id AND p.role IN ('Desk Officer', 'Chief')))
    AND p.id IS DISTINCT FROM NEW.requested_by
  ON CONFLICT (event_key) WHERE event_key IS NOT NULL DO NOTHING;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_notify_on_backup_request_create ON public.backup_requests;
CREATE TRIGGER trg_notify_on_backup_request_create
AFTER INSERT ON public.backup_requests
FOR EACH ROW EXECUTE FUNCTION public.notify_on_backup_request_create();

ALTER TABLE public.incident_station_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incident_assignment_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.responder_report_drafts ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.incident_station_assignments, public.incident_assignment_history TO authenticated, service_role;
GRANT SELECT, DELETE ON public.responder_report_drafts TO authenticated;

DROP POLICY IF EXISTS "Responders read their incident station assignments" ON public.incident_station_assignments;
CREATE POLICY "Responders read their incident station assignments"
  ON public.incident_station_assignments FOR SELECT TO authenticated
  USING (auth.uid() = ANY(assigned_officer_ids));

DROP POLICY IF EXISTS "Responders read assigned station incidents" ON public.incidents;
CREATE POLICY "Responders read assigned station incidents"
  ON public.incidents FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.incident_station_assignments a
    WHERE a.incident_id = incidents.id AND auth.uid() = ANY(a.assigned_officer_ids)
      AND a.status IN ('accepted', 'assigned', 'in_progress', 'completed')
  ));

DROP POLICY IF EXISTS "Responders read assignment history for their teams" ON public.incident_assignment_history;
CREATE POLICY "Responders read assignment history for their teams"
  ON public.incident_assignment_history FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.incident_station_assignments a
    WHERE a.id = station_assignment_id AND auth.uid() = ANY(a.assigned_officer_ids)
  ));

DROP POLICY IF EXISTS "Responders manage their own report drafts" ON public.responder_report_drafts;
DROP POLICY IF EXISTS "Responders read their own report drafts" ON public.responder_report_drafts;
DROP POLICY IF EXISTS "Responders delete their own report drafts" ON public.responder_report_drafts;
CREATE POLICY "Responders read their own report drafts"
  ON public.responder_report_drafts FOR SELECT TO authenticated
  USING (author_id = auth.uid());
CREATE POLICY "Responders delete their own report drafts"
  ON public.responder_report_drafts FOR DELETE TO authenticated
  USING (author_id = auth.uid());

CREATE OR REPLACE FUNCTION public.save_responder_report_draft(
  p_incident_id uuid,
  p_agency_type text,
  p_draft_details jsonb,
  p_status text DEFAULT 'draft'
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_revision integer;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF jsonb_typeof(p_draft_details) <> 'object' OR p_status NOT IN ('draft', 'ready_for_review') THEN
    RAISE EXCEPTION 'Invalid responder draft';
  END IF;
  PERFORM 1 FROM public.incidents WHERE id = p_incident_id AND status <> 'closed' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'incident_is_locked: Closed incidents cannot be edited'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
    WHERE a.incident_id = p_incident_id AND v_user_id = ANY(a.assigned_officer_ids)
      AND a.status IN ('accepted', 'assigned', 'in_progress', 'completed')
      AND NOT (v_user_id = ANY(a.completed_officer_ids))) THEN
    RAISE EXCEPTION 'Incident is not assigned to this responder' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.responder_report_drafts(incident_id, author_id, agency_type, draft_details, status)
    VALUES (p_incident_id, v_user_id, lower(p_agency_type), p_draft_details, p_status)
    ON CONFLICT (incident_id, author_id, agency_type) DO UPDATE SET
      draft_details = EXCLUDED.draft_details, status = EXCLUDED.status,
      revision = responder_report_drafts.revision + 1, updated_at = now()
    RETURNING revision INTO v_revision;
  RETURN v_revision;
END;
$$;

-- Seed the new station-scoped model from the compatibility columns. Existing
-- lead ownership and responder/resource arrays remain intact on incidents.
INSERT INTO public.incident_station_assignments (
  incident_id, station_id, agency_id, role, status,
  assigned_officer_ids, assigned_resource_ids, dispatched_at, completed_at,
  created_at, updated_at
)
SELECT i.id, i.assigned_station_id, s.agency_id, 'lead',
  CASE
    WHEN i.status IN ('resolved', 'closed') THEN 'completed'
    WHEN i.status = 'rejected' THEN 'released'
    WHEN i.status = 'in_progress' THEN 'in_progress'
    ELSE 'assigned'
  END,
  CASE WHEN cardinality(COALESCE(i.assigned_officer_ids, '{}'::uuid[])) > 0 THEN i.assigned_officer_ids
    WHEN i.assigned_officer_id IS NOT NULL THEN ARRAY[i.assigned_officer_id] ELSE '{}'::uuid[] END,
  COALESCE(i.assigned_resource_ids, '{}'::integer[]),
  i.updated_at,
  CASE WHEN i.status IN ('resolved', 'closed') THEN COALESCE(i.resolved_at, i.updated_at) END,
  COALESCE(i.created_at, now()), COALESCE(i.updated_at, now())
FROM public.incidents i
JOIN public.agency_stations s ON s.id = i.assigned_station_id
WHERE i.assigned_station_id IS NOT NULL
ON CONFLICT (incident_id, station_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.workflow_actor_is_dispatcher(p_incident_id uuid, p_actor_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    JOIN public.incidents i ON i.id = p_incident_id
    LEFT JOIN public.agencies incident_agency ON lower(incident_agency.short_name) =
      CASE lower(i.agency_type) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(i.agency_type) END
    WHERE p.id = p_actor_id
      AND p.role IN ('Admin', 'Chief', 'Desk Officer')
      AND (
        p.email = 'pin-admin@system.ireport.local'
        OR p.role = 'Admin'
        OR (p.agency_id = incident_agency.id AND (p.station_id IS NULL OR EXISTS (
          SELECT 1 FROM public.agency_stations ast
          WHERE ast.id = p.station_id AND ast.agency_id = incident_agency.id
        )))
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.workflow_actor_is_station_dispatcher(p_station_id integer, p_actor_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    JOIN public.agency_stations s ON s.id = p_station_id
    WHERE p.id = p_actor_id AND p.role IN ('Admin', 'Chief', 'Desk Officer')
      AND (p.email = 'pin-admin@system.ireport.local' OR p.role = 'Admin'
        OR (p.agency_id = s.agency_id AND (p.station_id IS NULL OR p.station_id = s.id)))
  );
$$;

DROP POLICY IF EXISTS "Dispatchers read incident assignment history" ON public.incident_assignment_history;
CREATE POLICY "Dispatchers read incident assignment history"
  ON public.incident_assignment_history FOR SELECT TO authenticated
  USING (
    (station_assignment_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.incident_station_assignments a
      WHERE a.id = station_assignment_id
        AND public.workflow_actor_is_station_dispatcher(a.station_id, auth.uid())
    ))
    OR (station_assignment_id IS NULL AND public.workflow_actor_is_dispatcher(incident_id, auth.uid()))
  );

CREATE OR REPLACE FUNCTION public.workflow_require_actor_identity(p_actor_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'A verified actor is required' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(current_setting('request.jwt.claim.role', true), '') <> 'service_role'
     AND auth.uid() IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'Actor identity does not match the authenticated user' USING ERRCODE = '42501';
  END IF;
END;
$$;

DROP POLICY IF EXISTS "Dispatchers read incident station assignments" ON public.incident_station_assignments;
CREATE POLICY "Dispatchers read incident station assignments"
  ON public.incident_station_assignments FOR SELECT TO authenticated
  USING (public.workflow_actor_is_station_dispatcher(station_id, auth.uid()));

DROP POLICY IF EXISTS "Dispatchers read participating incidents" ON public.incidents;
CREATE POLICY "Dispatchers read participating incidents" ON public.incidents FOR SELECT TO authenticated
USING (public.workflow_actor_is_dispatcher(id, auth.uid()) OR EXISTS (
  SELECT 1 FROM public.incident_station_assignments a WHERE a.incident_id = incidents.id
    AND a.status <> 'released' AND public.workflow_actor_is_station_dispatcher(a.station_id, auth.uid())
) OR EXISTS (
  SELECT 1 FROM public.backup_requests b WHERE b.incident_id = incidents.id
    AND b.status IN ('pending', 'acknowledged')
    AND public.workflow_actor_is_station_dispatcher(b.target_station_id, auth.uid())
));

CREATE OR REPLACE FUNCTION public.workflow_require_dispatch_actor(p_incident_id uuid, p_actor_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_actor_id IS NULL OR NOT public.workflow_actor_is_dispatcher(p_incident_id, p_actor_id) THEN
    RAISE EXCEPTION 'A verified dispatcher is required' USING ERRCODE = '42501';
  END IF;
  PERFORM public.workflow_require_actor_identity(p_actor_id);
END;
$$;

-- Existing installations already append history from an incident UPDATE trigger.
-- Add history only when that trigger did not record this transition.
CREATE OR REPLACE FUNCTION public.workflow_record_status_history(
  p_incident_id uuid, p_status text, p_notes text, p_actor_id uuid, p_changed_at timestamptz
)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.incident_status_history(incident_id, status, notes, changed_by, changed_at)
  SELECT p_incident_id, p_status, p_notes, p_actor_id::text, p_changed_at
  WHERE NOT EXISTS (SELECT 1 FROM public.incident_status_history h
    WHERE h.incident_id = p_incident_id AND h.status = p_status AND h.changed_at = p_changed_at);
$$;
REVOKE ALL ON FUNCTION public.workflow_record_status_history(uuid, text, text, uuid, timestamptz)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.save_final_report_draft(
  p_incident_id uuid,
  p_agency_type text,
  p_draft_details jsonb,
  p_status text,
  p_author_id uuid,
  p_expected_revision integer DEFAULT NULL
)
RETURNS TABLE(id bigint, incident_id uuid, agency_type text, draft_details jsonb,
              status text, author_id uuid, updated_at timestamptz, revision integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_incident public.incidents%ROWTYPE;
  v_draft public.final_report_drafts%ROWTYPE;
BEGIN
  PERFORM public.workflow_require_dispatch_actor(p_incident_id, p_author_id);
  SELECT * INTO v_incident FROM public.incidents i WHERE i.id = p_incident_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident not found'; END IF;
  SELECT * INTO v_draft FROM public.final_report_drafts
    WHERE final_report_drafts.incident_id = p_incident_id FOR UPDATE;
  IF v_incident.status = 'closed' THEN
    IF FOUND AND v_draft.status = 'published'
       AND v_draft.published_by_user_id = p_author_id
       AND p_expected_revision IN (v_draft.revision, v_draft.revision - 1) THEN
      RETURN QUERY SELECT d.id, d.incident_id, d.agency_type, d.draft_details,
        d.status, d.author_id, d.updated_at, d.revision
        FROM public.final_report_drafts d WHERE d.incident_id = p_incident_id;
      RETURN;
    END IF;
    RAISE EXCEPTION 'incident_is_locked: Closed incidents cannot be edited';
  END IF;
  IF p_status NOT IN ('draft', 'ready_for_review') OR jsonb_typeof(p_draft_details) <> 'object' THEN
    RAISE EXCEPTION 'Invalid report draft';
  END IF;
  IF FOUND THEN
    IF p_expected_revision IS NULL OR p_expected_revision <> v_draft.revision THEN
      RAISE EXCEPTION 'draft_revision_conflict: This report changed in another session. Reload it before saving.'
        USING ERRCODE = '40001';
    END IF;
  UPDATE public.final_report_drafts d SET
      agency_type = CASE lower(p_agency_type) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(p_agency_type) END,
      draft_details = p_draft_details,
      status = p_status, author_id = p_author_id,
      revision = d.revision + 1, updated_at = now(),
      published_at = NULL, published_by_user_id = NULL
    WHERE d.id = v_draft.id;
  ELSE
    IF COALESCE(p_expected_revision, 0) <> 0 THEN
      RAISE EXCEPTION 'draft_revision_conflict: This report was removed. Reload it before saving.'
        USING ERRCODE = '40001';
    END IF;
    INSERT INTO public.final_report_drafts
      (incident_id, agency_type, draft_details, status, author_id, revision, updated_at)
    VALUES (p_incident_id,
      CASE lower(p_agency_type) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(p_agency_type) END,
      p_draft_details, p_status, p_author_id, 1, now());
  END IF;
  RETURN QUERY SELECT d.id, d.incident_id, d.agency_type, d.draft_details,
    d.status, d.author_id, d.updated_at, d.revision
    FROM public.final_report_drafts d WHERE d.incident_id = p_incident_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.publish_final_report(
  p_incident_id uuid,
  p_expected_revision integer,
  p_operation_id uuid,
  p_publisher_id uuid,
  p_override_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_incident public.incidents%ROWTYPE;
  v_draft public.final_report_drafts%ROWTYPE;
  v_report public.final_reports%ROWTYPE;
  v_unfinished integer;
  v_override text := NULLIF(btrim(p_override_reason), '');
BEGIN
  PERFORM public.workflow_require_dispatch_actor(p_incident_id, p_publisher_id);
  IF p_operation_id IS NULL OR p_expected_revision IS NULL THEN
    RAISE EXCEPTION 'A stable publish operation id and expected draft revision are required';
  END IF;
  SELECT * INTO v_report FROM public.final_reports
    WHERE publish_operation_id = p_operation_id;
  IF FOUND THEN
    IF v_report.incident_id IS DISTINCT FROM p_incident_id
       OR v_report.completed_by_user_id IS DISTINCT FROM p_publisher_id THEN
      RAISE EXCEPTION 'publish_operation_conflict: Operation id belongs to a different publication';
    END IF;
    RETURN to_jsonb(v_report);
  END IF;

  SELECT * INTO v_incident FROM public.incidents WHERE id = p_incident_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident not found'; END IF;
  IF v_incident.status = 'closed' THEN
    RAISE EXCEPTION 'incident_is_locked: Incident is already closed';
  END IF;
  SELECT * INTO v_draft FROM public.final_report_drafts
    WHERE incident_id = p_incident_id FOR UPDATE;
  IF NOT FOUND OR v_draft.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'draft_revision_conflict: Reload the report before publishing' USING ERRCODE = '40001';
  END IF;
  IF v_draft.status <> 'ready_for_review' THEN
    RAISE EXCEPTION 'Report must be submitted for review before it can be published';
  END IF;
  IF jsonb_typeof(v_draft.draft_details) IS DISTINCT FROM 'object' OR v_draft.draft_details = '{}'::jsonb
     OR NOT EXISTS (
       SELECT 1 FROM jsonb_each_text(v_draft.draft_details) e(key, value)
       WHERE key IN ('summary', 'actionsTaken', 'outcome', 'narrative', 'fireLocation',
                     'classOfFire', 'disaster_type', 'natureOfCall', 'incidentLocation')
         AND NULLIF(btrim(value), '') IS NOT NULL
     ) THEN
    RAISE EXCEPTION 'Report documentation is incomplete';
  END IF;

  SELECT count(*) INTO v_unfinished
    FROM public.incident_station_assignments a
    WHERE a.incident_id = p_incident_id
      AND a.status IN ('pending', 'accepted', 'assigned', 'in_progress');
  v_unfinished := v_unfinished + (
    SELECT count(*) FROM public.backup_requests b
    WHERE b.incident_id = p_incident_id AND b.status IN ('pending', 'acknowledged')
  );
  IF v_unfinished > 0 AND v_override IS NULL THEN
    RAISE EXCEPTION 'unfinished_assignments: Complete every participating station assignment before publishing';
  END IF;
  IF v_override IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = p_publisher_id AND (p.role = 'Admin' OR p.email = 'pin-admin@system.ireport.local')
  ) THEN
    RAISE EXCEPTION 'Only an administrator can override unfinished assignments' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.final_reports (
    incident_id, report_details, completed_by_user_id, completed_at,
    publish_operation_id, publication_override_reason
  ) VALUES (
    p_incident_id, v_draft.draft_details, p_publisher_id, now(),
    p_operation_id, v_override
  ) RETURNING * INTO v_report;

  UPDATE public.incidents SET status = 'closed', resolved_at = COALESCE(resolved_at, now()),
    updated_at = now(), updated_by = p_publisher_id::text
    WHERE id = p_incident_id;
  PERFORM public.workflow_record_status_history(p_incident_id, 'closed',
    CASE WHEN v_override IS NULL THEN 'Final report published' ELSE 'Final report published with override: ' || v_override END,
    p_publisher_id, now());
  UPDATE public.final_report_drafts SET status = 'published',
    revision = revision + 1, updated_at = now(), published_at = now(),
    published_by_user_id = p_publisher_id
    WHERE id = v_draft.id;
  INSERT INTO public.incident_assignment_history
    (incident_id, action, before_state, after_state, actor_id, notes)
  VALUES (p_incident_id, 'final_report_published', to_jsonb(v_incident),
    jsonb_build_object('report_id', v_report.id, 'operation_id', p_operation_id, 'status', 'closed'),
    p_publisher_id, v_override);
  RETURN to_jsonb(v_report);
END;
$$;

CREATE OR REPLACE FUNCTION public.dispatch_incident_assignment(
  p_incident_id uuid,
  p_status text,
  p_expected_updated_at timestamptz,
  p_actor_id uuid,
  p_station_id integer DEFAULT NULL,
  p_officer_ids uuid[] DEFAULT NULL,
  p_primary_officer_id uuid DEFAULT NULL,
  p_resource_ids integer[] DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_casualties_category text DEFAULT NULL,
  p_casualties_count integer DEFAULT NULL,
  p_release_assignments boolean DEFAULT false,
  p_transfer_lead boolean DEFAULT false,
  p_agency_type text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_incident public.incidents%ROWTYPE;
  v_agency_id integer;
  v_agency_type text;
  v_station_agency_id integer;
  v_old_station integer;
  v_assignment public.incident_station_assignments%ROWTYPE;
  v_officers uuid[];
  v_resources integer[];
  v_lead_officer uuid;
  v_now timestamptz := now();
  v_unfinished integer;
  v_before jsonb;
BEGIN
  PERFORM public.workflow_require_actor_identity(p_actor_id);
  SELECT * INTO v_incident FROM public.incidents WHERE id = p_incident_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident not found'; END IF;
  IF NOT public.workflow_actor_is_dispatcher(p_incident_id, p_actor_id)
     AND NOT (COALESCE(v_incident.agency_type, 'unknown') = 'unknown'
       AND public.workflow_actor_is_station_dispatcher(p_station_id, p_actor_id)) THEN
    RAISE EXCEPTION 'A verified dispatcher is required' USING ERRCODE = '42501';
  END IF;
  IF p_expected_updated_at IS NULL OR v_incident.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'incident_revision_conflict: Refresh this incident before dispatching' USING ERRCODE = '40001';
  END IF;
  IF v_incident.status = 'closed' THEN RAISE EXCEPTION 'incident_is_locked: Incident is closed'; END IF;
  IF p_status = 'closed' THEN
    RAISE EXCEPTION 'final_report_required: Publish the reviewed final report to close this incident';
  END IF;
  IF p_status NOT IN ('pending', 'assigned', 'in_progress', 'responding', 'resolved') THEN
    RAISE EXCEPTION 'Unsupported incident status';
  END IF;
  v_agency_type := lower(COALESCE(NULLIF(btrim(p_agency_type), ''), v_incident.agency_type, 'unknown'));
  IF v_agency_type = 'pdrrmo' THEN v_agency_type := 'mdrrmo'; END IF;
  SELECT id INTO v_agency_id FROM public.agencies WHERE lower(short_name) = v_agency_type LIMIT 1;
  IF v_agency_id IS NULL AND NOT (p_status = 'pending' AND v_agency_type = 'unknown') THEN
    RAISE EXCEPTION 'dispatch_agency_required: Select a configured response agency';
  END IF;

  v_old_station := v_incident.assigned_station_id;
  IF p_station_id IS NOT NULL THEN
    SELECT agency_id INTO v_station_agency_id FROM public.agency_stations WHERE id = p_station_id FOR UPDATE;
    IF NOT FOUND OR v_station_agency_id IS DISTINCT FROM v_agency_id THEN
      RAISE EXCEPTION 'station_agency_mismatch: Station does not belong to the incident agency';
    END IF;
    IF NOT public.workflow_actor_is_station_dispatcher(p_station_id, p_actor_id) THEN
      RAISE EXCEPTION 'A dispatcher for the selected station is required' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF v_old_station IS NOT NULL AND p_station_id IS NOT NULL AND p_station_id <> v_old_station AND NOT p_transfer_lead THEN
    RAISE EXCEPTION 'transfer_confirmation_required: Changing the lead station requires an explicit transfer';
  END IF;
  IF p_station_id IS NULL AND p_status IN ('assigned', 'in_progress', 'responding') AND v_old_station IS NULL THEN
    RAISE EXCEPTION 'dispatch_plan_required: Select a station before dispatch';
  END IF;

  v_officers := COALESCE(p_officer_ids,
    CASE WHEN cardinality(COALESCE(v_incident.assigned_officer_ids, '{}'::uuid[])) > 0
      THEN v_incident.assigned_officer_ids
      WHEN v_incident.assigned_officer_id IS NULL THEN '{}'::uuid[]
      ELSE ARRAY[v_incident.assigned_officer_id] END);
  v_resources := COALESCE(p_resource_ids, v_incident.assigned_resource_ids, '{}'::integer[]);
  IF p_status = 'pending' THEN
    IF cardinality(v_officers) > 0 OR cardinality(v_resources) > 0 THEN
      RAISE EXCEPTION 'status_assignment_conflict: Clear responders and resources before returning to pending';
    END IF;
    IF EXISTS (SELECT 1 FROM public.incident_station_assignments a
      WHERE a.incident_id = p_incident_id AND a.role = 'supporting'
        AND a.status IN ('accepted', 'assigned', 'in_progress')) THEN
      RAISE EXCEPTION 'unfinished_assignments: Supporting teams must complete before the incident returns to pending';
    END IF;
    IF EXISTS (SELECT 1 FROM public.backup_requests b
      WHERE b.incident_id = p_incident_id AND b.status IN ('pending', 'acknowledged')) THEN
      RAISE EXCEPTION 'unfinished_assignments: Route or reject open assistance requests before returning to pending';
    END IF;
    IF v_old_station IS NOT NULL THEN
      UPDATE public.incident_station_assignments SET role = 'supporting', status = 'released',
        completed_at = v_now, revision = revision + 1, updated_by = p_actor_id, updated_at = v_now
        WHERE incident_id = p_incident_id AND station_id = v_old_station AND role = 'lead';
    END IF;
    UPDATE public.profiles p SET status = 'available'
      WHERE p.id = ANY(COALESCE(v_incident.assigned_officer_ids, '{}'::uuid[]))
        AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
          WHERE a.status IN ('accepted', 'assigned', 'in_progress') AND p.id = ANY(a.assigned_officer_ids));
    UPDATE public.agency_resources r SET status = 'available', updated_at = v_now
      WHERE r.id = ANY(COALESCE(v_incident.assigned_resource_ids, '{}'::integer[]))
        AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
          WHERE a.status IN ('accepted', 'assigned', 'in_progress') AND r.id = ANY(a.assigned_resource_ids));
    UPDATE public.incidents SET status = 'pending', agency_type = v_agency_type, assigned_station_id = NULL,
      assigned_officer_id = NULL, assigned_officer_ids = '{}'::uuid[], assigned_resource_ids = '{}'::integer[],
      casualties_category = COALESCE(p_casualties_category, casualties_category),
      casualties_count = COALESCE(p_casualties_count, casualties_count),
      updated_at = v_now, updated_by = p_actor_id::text WHERE id = p_incident_id;
    IF v_incident.status <> 'pending' THEN
      PERFORM public.workflow_record_status_history(p_incident_id, 'pending', p_notes, p_actor_id, v_now);
    END IF;
    INSERT INTO public.incident_assignment_history
      (incident_id, action, before_state, after_state, actor_id, notes)
    VALUES (p_incident_id, 'lead_assignment_released', to_jsonb(v_incident),
      jsonb_build_object('status', 'pending', 'assigned_station_id', NULL), p_actor_id, p_notes);
    RETURN jsonb_build_object('success', true, 'status', 'pending', 'updated_at', v_now);
  ELSIF p_station_id IS NULL THEN
    p_station_id := v_old_station;
  END IF;
  IF p_station_id IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM unnest(v_officers) wanted(id)
      LEFT JOIN public.profiles p ON p.id = wanted.id
      WHERE p.id IS NULL OR p.agency_id IS DISTINCT FROM v_agency_id OR p.station_id IS DISTINCT FROM p_station_id
         OR p.role NOT IN ('Field Officer', 'Chief', 'Desk Officer')
    ) THEN RAISE EXCEPTION 'officer_ownership_mismatch: Every responder must belong to the selected station'; END IF;
  IF EXISTS (
      SELECT 1 FROM unnest(v_resources) wanted(id)
      LEFT JOIN public.agency_resources r ON r.id = wanted.id
      LEFT JOIN public.agency_stations s ON s.id = r.station_id
      WHERE r.id IS NULL OR s.agency_id IS DISTINCT FROM v_agency_id OR r.station_id IS DISTINCT FROM p_station_id
    ) THEN RAISE EXCEPTION 'resource_ownership_mismatch: Every resource must belong to the selected station'; END IF;
  END IF;

  PERFORM 1 FROM public.profiles WHERE id = ANY(v_officers) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.agency_resources WHERE id = ANY(v_resources) ORDER BY id FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = ANY(v_officers) AND (p.status IS NULL OR p.status NOT IN ('available', 'on_duty'))
      AND NOT (p.id = ANY(COALESCE(v_incident.assigned_officer_ids, '{}'::uuid[]))
        OR p.id IS NOT DISTINCT FROM v_incident.assigned_officer_id)
  ) THEN RAISE EXCEPTION 'officer_unavailable: A selected responder is already assigned'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.agency_resources r
    WHERE r.id = ANY(v_resources) AND r.status IS DISTINCT FROM 'available'
      AND NOT (r.id = ANY(COALESCE(v_incident.assigned_resource_ids, '{}'::integer[])))
  ) THEN RAISE EXCEPTION 'resource_unavailable: A selected resource is already deployed'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.incident_station_assignments a
    WHERE a.incident_id <> p_incident_id AND a.status IN ('accepted', 'assigned', 'in_progress')
      AND (a.assigned_officer_ids && v_officers OR a.assigned_resource_ids && v_resources)
  ) THEN RAISE EXCEPTION 'assignment_conflict: A responder or resource is on another active team'; END IF;

  SELECT * INTO v_assignment FROM public.incident_station_assignments a
    WHERE a.incident_id = p_incident_id AND a.station_id = p_station_id FOR UPDATE;
  v_before := CASE WHEN FOUND THEN to_jsonb(v_assignment) ELSE NULL END;
  IF v_old_station IS NOT NULL AND v_old_station <> p_station_id THEN
    UPDATE public.incident_station_assignments SET role = 'supporting', revision = revision + 1,
      updated_by = p_actor_id, updated_at = v_now
      WHERE incident_id = p_incident_id AND station_id = v_old_station AND role = 'lead';
  END IF;
  INSERT INTO public.incident_station_assignments (
    incident_id, station_id, agency_id, role, status,
    assigned_officer_ids, completed_officer_ids, assigned_resource_ids,
    dispatched_at, created_by, updated_by, created_at, updated_at
  ) VALUES (
    p_incident_id, p_station_id, v_agency_id, 'lead',
    CASE WHEN p_status IN ('in_progress', 'responding') THEN 'in_progress' ELSE 'assigned' END,
    v_officers, COALESCE(v_assignment.completed_officer_ids, '{}'::uuid[]), v_resources,
    v_now, p_actor_id, p_actor_id, v_now, v_now
  ) ON CONFLICT (incident_id, station_id) DO UPDATE SET
    role = 'lead', status = CASE WHEN EXCLUDED.status = 'in_progress' THEN 'in_progress'
      WHEN incident_station_assignments.status = 'in_progress' THEN 'in_progress' ELSE 'assigned' END,
    assigned_officer_ids = EXCLUDED.assigned_officer_ids,
    completed_officer_ids = ARRAY(
      SELECT x FROM unnest(incident_station_assignments.completed_officer_ids) x
      WHERE x = ANY(EXCLUDED.assigned_officer_ids)
    ),
    assigned_resource_ids = EXCLUDED.assigned_resource_ids,
    revision = incident_station_assignments.revision + 1,
    updated_by = p_actor_id, updated_at = v_now
  RETURNING * INTO v_assignment;

  v_lead_officer := CASE WHEN p_primary_officer_id = ANY(v_officers) THEN p_primary_officer_id ELSE v_officers[1] END;
  UPDATE public.incidents SET
    status = CASE WHEN p_status = 'responding' THEN 'in_progress' ELSE p_status END,
    agency_type = v_agency_type,
    assigned_station_id = p_station_id,
    assigned_officer_id = v_lead_officer,
    assigned_officer_ids = v_officers,
    assigned_resource_ids = v_resources,
    casualties_category = COALESCE(p_casualties_category, casualties_category),
    casualties_count = COALESCE(p_casualties_count, casualties_count),
    resolved_at = CASE WHEN p_status = 'resolved' THEN v_now ELSE resolved_at END,
    first_response_at = CASE WHEN p_status IN ('in_progress', 'responding') THEN COALESCE(first_response_at, v_now) ELSE first_response_at END,
    updated_at = v_now, updated_by = p_actor_id::text
    WHERE id = p_incident_id;

  UPDATE public.profiles p SET status = 'available'
    WHERE p.id = ANY(COALESCE(v_incident.assigned_officer_ids, '{}'::uuid[]))
      AND NOT p.id = ANY(v_officers)
      AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
        WHERE a.id <> v_assignment.id AND a.status IN ('accepted', 'assigned', 'in_progress')
          AND p.id = ANY(a.assigned_officer_ids));
  UPDATE public.profiles SET status = 'busy' WHERE id = ANY(v_officers);
  UPDATE public.agency_resources r SET status = 'available', updated_at = v_now
    WHERE r.id = ANY(COALESCE(v_incident.assigned_resource_ids, '{}'::integer[]))
      AND NOT r.id = ANY(v_resources)
      AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
        WHERE a.id <> v_assignment.id AND a.status IN ('accepted', 'assigned', 'in_progress')
          AND r.id = ANY(a.assigned_resource_ids));
  UPDATE public.agency_resources SET status = 'deployed', updated_at = v_now WHERE id = ANY(v_resources);

  IF p_status = 'resolved' THEN
    IF NOT (COALESCE(v_assignment.assigned_officer_ids, '{}'::uuid[])
      <@ COALESCE(v_assignment.completed_officer_ids, '{}'::uuid[])) THEN
      RAISE EXCEPTION 'unfinished_assignments: Lead responders have not all submitted documentation';
    END IF;
    UPDATE public.incident_station_assignments SET status = 'completed', completed_at = v_now,
      revision = revision + 1, updated_by = p_actor_id, updated_at = v_now
      WHERE id = v_assignment.id RETURNING * INTO v_assignment;
    SELECT count(*) INTO v_unfinished FROM public.incident_station_assignments
      WHERE incident_id = p_incident_id AND status IN ('pending', 'accepted', 'assigned', 'in_progress');
    v_unfinished := v_unfinished + (
      SELECT count(*) FROM public.backup_requests b
      WHERE b.incident_id = p_incident_id AND b.status IN ('pending', 'acknowledged')
    );
    IF v_unfinished > 0 THEN RAISE EXCEPTION 'unfinished_assignments: Complete all participating station assignments'; END IF;
  END IF;

  IF p_status IS DISTINCT FROM v_incident.status THEN
    PERFORM public.workflow_record_status_history(p_incident_id, p_status, p_notes, p_actor_id, v_now);
  END IF;
  INSERT INTO public.incident_assignment_history
    (incident_id, station_assignment_id, action, before_state, after_state, actor_id, notes)
  VALUES (p_incident_id, v_assignment.id, CASE WHEN v_old_station IS NOT NULL AND v_old_station <> p_station_id
      THEN 'lead_transferred' ELSE 'lead_assignment_updated' END,
    v_before, to_jsonb(v_assignment), p_actor_id, p_notes);
  RETURN jsonb_build_object('success', true, 'assignment', to_jsonb(v_assignment), 'updated_at', v_now);
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_my_station_assignment(
  p_incident_id uuid,
  p_expected_revision integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_assignment public.incident_station_assignments%ROWTYPE;
  v_incident public.incidents%ROWTYPE;
  v_completed uuid[];
  v_done boolean;
  v_now timestamptz := now();
  v_unfinished integer;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_incident FROM public.incidents WHERE id = p_incident_id FOR UPDATE;
  IF NOT FOUND OR v_incident.status = 'closed' THEN RAISE EXCEPTION 'incident_is_locked: Incident is closed'; END IF;
  SELECT * INTO v_assignment FROM public.incident_station_assignments a
    WHERE a.incident_id = p_incident_id AND v_user_id = ANY(a.assigned_officer_ids)
      AND a.status IN ('accepted', 'assigned', 'in_progress', 'completed')
    ORDER BY CASE WHEN a.role = 'lead' THEN 0 ELSE 1 END LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident is not assigned to this responder' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.unit_reports r
    WHERE r.incident_id = p_incident_id AND r.responder_id = v_user_id) THEN
    RAISE EXCEPTION 'report_required: Submit your responder contribution before completing the assignment';
  END IF;
  IF v_user_id = ANY(COALESCE(v_assignment.completed_officer_ids, '{}'::uuid[])) THEN
    RETURN jsonb_build_object('success', true, 'assignment', to_jsonb(v_assignment),
      'team_completed', v_assignment.status = 'completed');
  END IF;
  IF p_expected_revision IS NOT NULL AND p_expected_revision <> v_assignment.revision THEN
    RAISE EXCEPTION 'assignment_revision_conflict: Refresh your assignment before completing it' USING ERRCODE = '40001';
  END IF;
  v_completed := ARRAY(SELECT DISTINCT x FROM unnest(v_assignment.completed_officer_ids || v_user_id) x);
  v_done := COALESCE(v_assignment.assigned_officer_ids, '{}'::uuid[]) <@ v_completed;
  UPDATE public.incident_station_assignments SET
    completed_officer_ids = v_completed,
    status = CASE WHEN v_done THEN 'completed' ELSE 'in_progress' END,
    completed_at = CASE WHEN v_done THEN COALESCE(completed_at, v_now) ELSE completed_at END,
    revision = revision + 1, updated_by = v_user_id, updated_at = v_now
    WHERE id = v_assignment.id RETURNING * INTO v_assignment;
  DELETE FROM public.responder_report_drafts
    WHERE incident_id = p_incident_id AND author_id = v_user_id;
  INSERT INTO public.incident_assignment_history
    (incident_id, station_assignment_id, action, before_state, after_state, actor_id)
  VALUES (p_incident_id, v_assignment.id, 'responder_completed', NULL, to_jsonb(v_assignment), v_user_id);

  IF v_done THEN
    UPDATE public.profiles p SET status = 'available'
      WHERE p.id = v_user_id
        AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
          WHERE a.id <> v_assignment.id AND a.status IN ('accepted', 'assigned', 'in_progress')
            AND p.id = ANY(a.assigned_officer_ids));
    UPDATE public.profiles p SET status = 'available'
      WHERE p.id = ANY(v_assignment.assigned_officer_ids)
        AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
          WHERE a.id <> v_assignment.id AND a.status IN ('accepted', 'assigned', 'in_progress')
            AND p.id = ANY(a.assigned_officer_ids));
    UPDATE public.agency_resources r SET status = 'available', updated_at = v_now
      WHERE r.id = ANY(v_assignment.assigned_resource_ids)
        AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
          WHERE a.id <> v_assignment.id AND a.status IN ('accepted', 'assigned', 'in_progress')
            AND r.id = ANY(a.assigned_resource_ids));
    IF v_assignment.backup_request_id IS NOT NULL THEN
      UPDATE public.backup_requests SET status = 'resolved', resolved_at = v_now,
        resolved_by = v_user_id, routing_state = 'dispatched'
        WHERE id = v_assignment.backup_request_id AND status = 'assigned';
    END IF;
    SELECT count(*) INTO v_unfinished FROM public.incident_station_assignments
      WHERE incident_id = p_incident_id AND status IN ('pending', 'accepted', 'assigned', 'in_progress');
    v_unfinished := v_unfinished + (
      SELECT count(*) FROM public.backup_requests b
      WHERE b.incident_id = p_incident_id AND b.status IN ('pending', 'acknowledged')
    );
    IF v_unfinished = 0 AND v_incident.status NOT IN ('resolved', 'closed') THEN
      UPDATE public.incidents SET status = 'resolved', resolved_at = COALESCE(resolved_at, v_now),
        updated_at = v_now, updated_by = v_user_id::text WHERE id = p_incident_id;
      PERFORM public.workflow_record_status_history(p_incident_id, 'resolved', 'All participating station assignments completed', v_user_id, v_now);
    END IF;
  END IF;
  RETURN jsonb_build_object('success', true, 'assignment', to_jsonb(v_assignment), 'team_completed', v_done);
END;
$$;

CREATE OR REPLACE FUNCTION public.update_my_station_progress(
  p_incident_id uuid,
  p_new_status text,
  p_latitude numeric DEFAULT NULL,
  p_longitude numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_assignment public.incident_station_assignments%ROWTYPE;
  v_incident public.incidents%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF p_new_status NOT IN ('responding', 'in_progress') THEN RAISE EXCEPTION 'Unsupported responder progress state'; END IF;
  SELECT * INTO v_incident FROM public.incidents WHERE id = p_incident_id FOR UPDATE;
  IF NOT FOUND OR v_incident.status = 'closed' THEN RAISE EXCEPTION 'incident_is_locked: Incident is closed'; END IF;
  SELECT * INTO v_assignment FROM public.incident_station_assignments a
    WHERE a.incident_id = p_incident_id AND v_user_id = ANY(a.assigned_officer_ids)
      AND a.status IN ('accepted', 'assigned', 'in_progress')
      AND NOT (v_user_id = ANY(a.completed_officer_ids))
    ORDER BY CASE WHEN a.role = 'lead' THEN 0 ELSE 1 END LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident is not assigned to this responder' USING ERRCODE = '42501'; END IF;
  UPDATE public.incident_station_assignments SET status = 'in_progress',
    responder_latitude = COALESCE(p_latitude, responder_latitude),
    responder_longitude = COALESCE(p_longitude, responder_longitude),
    revision = revision + 1, updated_by = v_user_id, updated_at = v_now
    WHERE id = v_assignment.id RETURNING * INTO v_assignment;
  UPDATE public.incidents SET
    status = CASE WHEN status IN ('pending', 'assigned') THEN 'in_progress' ELSE status END,
    first_response_at = COALESCE(first_response_at, v_now),
    responder_latitude = CASE WHEN v_assignment.role = 'lead' THEN COALESCE(p_latitude, responder_latitude) ELSE responder_latitude END,
    responder_longitude = CASE WHEN v_assignment.role = 'lead' THEN COALESCE(p_longitude, responder_longitude) ELSE responder_longitude END,
    updated_at = v_now, updated_by = v_user_id::text WHERE id = p_incident_id;
  INSERT INTO public.incident_assignment_history(incident_id, station_assignment_id, action, after_state, actor_id)
    VALUES (p_incident_id, v_assignment.id, 'responder_progress_updated', to_jsonb(v_assignment), v_user_id);
  IF v_incident.status IN ('pending', 'assigned') THEN
    PERFORM public.workflow_record_status_history(p_incident_id, 'in_progress', 'Responder marked arrival/progress', v_user_id, v_now);
  END IF;
  RETURN jsonb_build_object('success', true, 'assignment', to_jsonb(v_assignment));
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_responder_contribution(
  p_incident_id uuid,
  p_agency text,
  p_title text,
  p_details jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_assignment public.incident_station_assignments%ROWTYPE;
  v_report public.unit_reports%ROWTYPE;
  v_key text;
  v_now timestamptz := now();
  v_completed uuid[];
  v_done boolean;
  v_unfinished integer;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF jsonb_typeof(p_details) IS DISTINCT FROM 'object' OR p_details = '{}'::jsonb THEN
    RAISE EXCEPTION 'Report documentation cannot be empty';
  END IF;
  PERFORM 1 FROM public.incidents WHERE id = p_incident_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident not found'; END IF;
  SELECT * INTO v_assignment FROM public.incident_station_assignments a
    WHERE a.incident_id = p_incident_id AND v_user_id = ANY(a.assigned_officer_ids)
      AND a.status IN ('accepted', 'assigned', 'in_progress', 'completed')
    ORDER BY CASE WHEN a.role = 'lead' THEN 0 ELSE 1 END LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident is not assigned to this responder' USING ERRCODE = '42501'; END IF;

  v_key := p_incident_id::text || ':' || v_user_id::text || ':' || lower(p_agency);
  IF NOT EXISTS (SELECT 1 FROM public.agencies g WHERE g.id = v_assignment.agency_id
    AND CASE lower(g.short_name) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(g.short_name) END =
        CASE lower(p_agency) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(p_agency) END) THEN
    RAISE EXCEPTION 'report_agency_mismatch: Use your participating team agency' USING ERRCODE = '42501';
  END IF;
  -- The first committed contribution is immutable. A retry returns it even
  -- when a form has regenerated timestamps or the incident was since closed.
  SELECT * INTO v_report FROM public.unit_reports WHERE submission_key = v_key;
  IF FOUND THEN
    RETURN jsonb_build_object('report', to_jsonb(v_report), 'team_completed', v_assignment.status = 'completed');
  END IF;
  IF EXISTS (SELECT 1 FROM public.incidents WHERE id = p_incident_id AND status = 'closed') THEN
    RAISE EXCEPTION 'incident_is_locked: Closed incidents cannot accept documentation';
  END IF;
  IF v_user_id = ANY(COALESCE(v_assignment.completed_officer_ids, '{}'::uuid[])) THEN
    RAISE EXCEPTION 'report_already_submitted: This responder has already completed their contribution';
  END IF;
  INSERT INTO public.unit_reports
    (incident_id, responder_id, agency, title, details, submission_key, station_assignment_id, submitted_at, created_at, updated_at)
  VALUES
    (p_incident_id, v_user_id, p_agency, p_title, p_details, v_key, v_assignment.id, v_now, v_now, v_now)
  ON CONFLICT (submission_key) WHERE submission_key IS NOT NULL DO UPDATE SET
    agency = EXCLUDED.agency, title = EXCLUDED.title, details = EXCLUDED.details,
    station_assignment_id = EXCLUDED.station_assignment_id,
    submitted_at = EXCLUDED.submitted_at, updated_at = EXCLUDED.updated_at
  RETURNING * INTO v_report;

  DELETE FROM public.responder_report_drafts WHERE incident_id = p_incident_id AND author_id = v_user_id;

  v_completed := ARRAY(SELECT DISTINCT x FROM unnest(v_assignment.completed_officer_ids || v_user_id) x);
  v_done := COALESCE(v_assignment.assigned_officer_ids, '{}'::uuid[]) <@ v_completed;
  UPDATE public.incident_station_assignments SET
    completed_officer_ids = v_completed,
    status = CASE WHEN v_done THEN 'completed' ELSE 'in_progress' END,
    completed_at = CASE WHEN v_done THEN COALESCE(completed_at, v_now) ELSE completed_at END,
    revision = revision + 1, updated_by = v_user_id, updated_at = v_now
    WHERE id = v_assignment.id RETURNING * INTO v_assignment;
  INSERT INTO public.incident_assignment_history
    (incident_id, station_assignment_id, action, after_state, actor_id)
  VALUES (p_incident_id, v_assignment.id, 'responder_contribution_submitted', to_jsonb(v_report), v_user_id);
  IF v_done THEN
    UPDATE public.profiles p SET status = 'available'
      WHERE p.id = v_user_id
        AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
          WHERE a.id <> v_assignment.id AND a.status IN ('accepted', 'assigned', 'in_progress')
            AND p.id = ANY(a.assigned_officer_ids));
    UPDATE public.profiles p SET status = 'available'
      WHERE p.id = ANY(v_assignment.assigned_officer_ids)
        AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
          WHERE a.id <> v_assignment.id AND a.status IN ('accepted', 'assigned', 'in_progress')
            AND p.id = ANY(a.assigned_officer_ids));
    UPDATE public.agency_resources r SET status = 'available', updated_at = v_now
      WHERE r.id = ANY(v_assignment.assigned_resource_ids)
        AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
          WHERE a.id <> v_assignment.id AND a.status IN ('accepted', 'assigned', 'in_progress')
            AND r.id = ANY(a.assigned_resource_ids));
    IF v_assignment.backup_request_id IS NOT NULL THEN
      UPDATE public.backup_requests SET status = 'resolved', resolved_at = v_now,
        resolved_by = v_user_id, routing_state = 'dispatched'
        WHERE id = v_assignment.backup_request_id AND status = 'assigned';
    END IF;
    SELECT count(*) INTO v_unfinished FROM public.incident_station_assignments a
      WHERE a.incident_id = p_incident_id AND a.status IN ('pending', 'accepted', 'assigned', 'in_progress');
    v_unfinished := v_unfinished + (
      SELECT count(*) FROM public.backup_requests b
      WHERE b.incident_id = p_incident_id AND b.status IN ('pending', 'acknowledged')
    );
    IF v_unfinished = 0 THEN
      UPDATE public.incidents SET status = 'resolved', resolved_at = COALESCE(resolved_at, v_now),
        updated_at = v_now, updated_by = v_user_id::text WHERE id = p_incident_id AND status <> 'resolved';
      IF FOUND THEN
        PERFORM public.workflow_record_status_history(p_incident_id, 'resolved', 'All participating station assignments completed', v_user_id, v_now);
      END IF;
    END IF;
  END IF;
  RETURN jsonb_build_object('report', to_jsonb(v_report), 'team_completed', v_done);
END;
$$;

CREATE OR REPLACE FUNCTION public.request_incident_assistance(
  p_incident_id uuid,
  p_display_code text DEFAULT NULL,
  p_request_key text DEFAULT NULL,
  p_request_details jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_assignment public.incident_station_assignments%ROWTYPE;
  v_incident public.incidents%ROWTYPE;
  v_agency_id integer;
  v_request public.backup_requests%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_incident FROM public.incidents WHERE id = p_incident_id AND status <> 'closed' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident is not open for assistance requests'; END IF;
  SELECT * INTO v_assignment FROM public.incident_station_assignments a
    WHERE a.incident_id = p_incident_id AND v_user_id = ANY(a.assigned_officer_ids)
      AND a.status IN ('accepted', 'assigned', 'in_progress')
      AND NOT (v_user_id = ANY(a.completed_officer_ids))
    ORDER BY CASE WHEN a.role = 'lead' THEN 0 ELSE 1 END LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident is not assigned to this responder' USING ERRCODE = '42501'; END IF;
  IF p_request_key IS NULL OR length(btrim(p_request_key)) < 16 THEN RAISE EXCEPTION 'A stable request key is required'; END IF;
  SELECT * INTO v_request FROM public.backup_requests WHERE request_key = p_request_key;
  IF FOUND THEN
    IF v_request.incident_id IS DISTINCT FROM p_incident_id
       OR v_request.requested_by IS DISTINCT FROM v_user_id THEN
      RAISE EXCEPTION 'request_key_conflict: Request key belongs to a different request';
    END IF;
    RETURN to_jsonb(v_request);
  END IF;
  SELECT agency_id INTO v_agency_id FROM public.agency_stations WHERE id = v_assignment.station_id;
  INSERT INTO public.backup_requests (
    incident_id, requested_by, requested_agency_id, requested_station_id,
    target_agency_id, target_station_id, status, request_key, request_details, routing_state, created_at
  ) VALUES (
    p_incident_id, v_user_id, v_agency_id, v_assignment.station_id,
    NULL, NULL, 'pending', p_request_key, COALESCE(p_request_details, '{}'::jsonb), 'dispatcher_queue', now()
  ) RETURNING * INTO v_request;
  RETURN to_jsonb(v_request);
END;
$$;

CREATE OR REPLACE FUNCTION public.route_backup_request(
  p_request_id bigint, p_target_station_id integer, p_actor_id uuid, p_notes text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_request public.backup_requests%ROWTYPE;
  v_incident public.incidents%ROWTYPE;
  v_agency_id integer;
BEGIN
  SELECT * INTO v_request FROM public.backup_requests WHERE id = p_request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Backup request not found'; END IF;
  PERFORM public.workflow_require_dispatch_actor(v_request.incident_id, p_actor_id);
  SELECT * INTO v_incident FROM public.incidents WHERE id = v_request.incident_id FOR UPDATE;
  SELECT * INTO v_request FROM public.backup_requests WHERE id = p_request_id FOR UPDATE;
  IF v_incident.status = 'closed' OR v_request.status <> 'pending' THEN
    RAISE EXCEPTION 'Only an open pending request can be routed';
  END IF;
  SELECT agency_id INTO v_agency_id FROM public.agency_stations WHERE id = p_target_station_id;
  IF NOT FOUND OR p_target_station_id = v_incident.assigned_station_id OR EXISTS (
    SELECT 1 FROM public.incident_station_assignments a
    WHERE a.incident_id = v_request.incident_id AND a.station_id = p_target_station_id
  ) THEN RAISE EXCEPTION 'Choose a receiving station that supplements the lead station'; END IF;
  IF v_request.target_station_id = p_target_station_id AND v_request.routing_state = 'station_selected' THEN
    RETURN to_jsonb(v_request);
  END IF;
  UPDATE public.backup_requests SET target_station_id = p_target_station_id,
    target_agency_id = v_agency_id, routing_state = 'station_selected', admin_notes = p_notes
    WHERE id = p_request_id RETURNING * INTO v_request;
  INSERT INTO public.notifications(recipient_id, incident_id, title, body, event_key, is_read, created_at)
  SELECT p.id, v_request.incident_id, 'Incoming station assistance request',
    'Your station has been asked to assist incident ' || left(v_request.incident_id::text, 8) || '.',
    'backup-request:' || COALESCE(v_request.request_key, p_request_id::text) || ':routed:' || p_target_station_id::text || ':' || p.id::text,
    false, now()
  FROM public.profiles p WHERE p.agency_id = v_agency_id AND p.role IN ('Chief', 'Desk Officer')
    AND (p.station_id = p_target_station_id OR p.station_id IS NULL)
  ON CONFLICT (event_key) WHERE event_key IS NOT NULL DO NOTHING;
  INSERT INTO public.incident_assignment_history(incident_id, action, after_state, actor_id, notes)
  VALUES (v_request.incident_id, 'assistance_routed', to_jsonb(v_request), p_actor_id, p_notes);
  RETURN to_jsonb(v_request);
END;
$$;

CREATE OR REPLACE FUNCTION public.respond_to_backup_request(
  p_request_id bigint,
  p_decision text,
  p_target_station_id integer,
  p_actor_id uuid,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request public.backup_requests%ROWTYPE;
  v_incident public.incidents%ROWTYPE;
  v_station_agency_id integer;
  v_target_agency_id integer;
BEGIN
  SELECT * INTO v_request FROM public.backup_requests WHERE id = p_request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Backup request not found'; END IF;
  PERFORM public.workflow_require_actor_identity(p_actor_id);
  SELECT * INTO v_incident FROM public.incidents WHERE id = v_request.incident_id FOR UPDATE;
  SELECT * INTO v_request FROM public.backup_requests WHERE id = p_request_id FOR UPDATE;
  IF v_incident.status = 'closed' THEN RAISE EXCEPTION 'Incident is closed'; END IF;
  IF p_decision = 'rejected' THEN
    IF NOT public.workflow_actor_is_dispatcher(v_request.incident_id, p_actor_id)
       AND NOT public.workflow_actor_is_station_dispatcher(v_request.target_station_id, p_actor_id) THEN
      RAISE EXCEPTION 'A lead or receiving station dispatcher is required to reject this request' USING ERRCODE = '42501';
    END IF;
    IF v_request.status <> 'pending' THEN RAISE EXCEPTION 'Only a pending request can be rejected'; END IF;
    UPDATE public.backup_requests SET status = 'rejected', cancelled_at = now(), cancelled_by = p_actor_id,
      admin_notes = p_notes, routing_state = 'dispatcher_queue'
      WHERE id = p_request_id RETURNING * INTO v_request;
  ELSIF p_decision = 'accepted' THEN
    IF p_target_station_id IS NULL THEN RAISE EXCEPTION 'Select a receiving station before accepting'; END IF;
    IF v_request.target_station_id IS NOT NULL AND v_request.target_station_id <> p_target_station_id THEN
      RAISE EXCEPTION 'Accept for the routed station; the lead dispatcher must reroute it first';
    END IF;
    SELECT agency_id INTO v_station_agency_id FROM public.agency_stations WHERE id = p_target_station_id FOR UPDATE;
    IF NOT FOUND OR p_target_station_id = v_incident.assigned_station_id THEN
      RAISE EXCEPTION 'Choose a receiving station that supplements the lead station';
    END IF;
    IF NOT public.workflow_actor_is_station_dispatcher(p_target_station_id, p_actor_id) THEN
      RAISE EXCEPTION 'A dispatcher for the receiving station is required to accept' USING ERRCODE = '42501';
    END IF;
    IF EXISTS (SELECT 1 FROM public.incident_station_assignments a
      WHERE a.incident_id = v_request.incident_id AND a.station_id = p_target_station_id) THEN
      RAISE EXCEPTION 'This station already has an assignment record for the incident';
    END IF;
    v_target_agency_id := v_station_agency_id;
    UPDATE public.backup_requests SET status = 'acknowledged', target_station_id = p_target_station_id,
      target_agency_id = v_target_agency_id, routing_state = 'accepted', acknowledged_at = now(),
      acknowledged_by = p_actor_id, admin_notes = p_notes
      WHERE id = p_request_id AND status IN ('pending', 'acknowledged') RETURNING * INTO v_request;
    IF NOT FOUND THEN RAISE EXCEPTION 'Backup request is no longer awaiting acceptance'; END IF;
  ELSE
    RAISE EXCEPTION 'Unsupported backup request decision';
  END IF;
  RETURN to_jsonb(v_request);
END;
$$;

CREATE OR REPLACE FUNCTION public.dispatch_backup_request(
  p_request_id bigint,
  p_station_id integer,
  p_officer_ids uuid[],
  p_resource_ids integer[],
  p_actor_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request public.backup_requests%ROWTYPE;
  v_station_agency_id integer;
  v_incident_agency_id integer;
  v_incident_status text;
  v_assignment public.incident_station_assignments%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_request FROM public.backup_requests WHERE id = p_request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Backup request not found'; END IF;
  PERFORM public.workflow_require_actor_identity(p_actor_id);
  SELECT status INTO v_incident_status FROM public.incidents WHERE id = v_request.incident_id FOR UPDATE;
  SELECT * INTO v_request FROM public.backup_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT public.workflow_actor_is_station_dispatcher(p_station_id, p_actor_id) THEN
    RAISE EXCEPTION 'A dispatcher for the receiving station is required to dispatch' USING ERRCODE = '42501';
  END IF;
  IF v_request.status = 'assigned' AND v_request.dispatch_assignment_id IS NOT NULL THEN
    SELECT * INTO v_assignment FROM public.incident_station_assignments WHERE id = v_request.dispatch_assignment_id;
    RETURN jsonb_build_object('request', to_jsonb(v_request), 'assignment', to_jsonb(v_assignment));
  END IF;
  IF v_incident_status = 'closed' THEN RAISE EXCEPTION 'Incident is closed'; END IF;
  IF v_request.status <> 'acknowledged' OR v_request.target_station_id IS DISTINCT FROM p_station_id THEN
    RAISE EXCEPTION 'Accept this request for the selected station before dispatching';
  END IF;
  SELECT agency_id INTO v_station_agency_id FROM public.agency_stations WHERE id = p_station_id FOR UPDATE;
  IF NOT FOUND OR v_station_agency_id IS DISTINCT FROM v_request.target_agency_id THEN
    RAISE EXCEPTION 'Receiving station does not belong to the accepted agency';
  END IF;
  IF COALESCE(cardinality(p_officer_ids), 0) = 0 THEN
    RAISE EXCEPTION 'Select at least one responder for the supporting assignment';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(COALESCE(p_officer_ids, '{}'::uuid[])) wanted(id)
    LEFT JOIN public.profiles p ON p.id = wanted.id
    WHERE p.id IS NULL OR p.station_id IS DISTINCT FROM p_station_id OR p.agency_id IS DISTINCT FROM v_station_agency_id
      OR p.status IS NULL OR p.status NOT IN ('available', 'on_duty')
  ) THEN RAISE EXCEPTION 'officer_unavailable: Select available responders at the receiving station'; END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(COALESCE(p_resource_ids, '{}'::integer[])) wanted(id)
    LEFT JOIN public.agency_resources r ON r.id = wanted.id
    LEFT JOIN public.agency_stations s ON s.id = r.station_id
    WHERE r.id IS NULL OR r.station_id IS DISTINCT FROM p_station_id OR s.agency_id IS DISTINCT FROM v_station_agency_id
      OR r.status IS DISTINCT FROM 'available'
  ) THEN RAISE EXCEPTION 'resource_unavailable: Select available resources at the receiving station'; END IF;
  PERFORM 1 FROM public.profiles WHERE id = ANY(COALESCE(p_officer_ids, '{}'::uuid[])) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.agency_resources WHERE id = ANY(COALESCE(p_resource_ids, '{}'::integer[])) ORDER BY id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.incident_station_assignments a
    WHERE a.status IN ('accepted', 'assigned', 'in_progress') AND
      (a.assigned_officer_ids && COALESCE(p_officer_ids, '{}'::uuid[]) OR a.assigned_resource_ids && COALESCE(p_resource_ids, '{}'::integer[])))
    THEN RAISE EXCEPTION 'assignment_conflict: A selected responder or resource is already assigned'; END IF;

  INSERT INTO public.incident_station_assignments (
    incident_id, station_id, agency_id, role, status, assigned_officer_ids,
    assigned_resource_ids, backup_request_id, requested_at, accepted_at,
    dispatched_at, created_by, updated_by
  ) VALUES (
    v_request.incident_id, p_station_id, v_station_agency_id, 'supporting', 'assigned',
    COALESCE(p_officer_ids, '{}'::uuid[]), COALESCE(p_resource_ids, '{}'::integer[]), p_request_id,
    v_request.created_at, v_request.acknowledged_at, v_now, p_actor_id, p_actor_id
  ) ON CONFLICT (backup_request_id) DO UPDATE SET
    assigned_officer_ids = EXCLUDED.assigned_officer_ids, assigned_resource_ids = EXCLUDED.assigned_resource_ids,
    status = 'assigned', revision = incident_station_assignments.revision + 1,
    updated_by = p_actor_id, updated_at = v_now
  RETURNING * INTO v_assignment;
  UPDATE public.backup_requests SET status = 'assigned', assigned_at = v_now,
    assigned_by = p_actor_id, routing_state = 'dispatched', dispatch_assignment_id = v_assignment.id
    WHERE id = p_request_id RETURNING * INTO v_request;
  INSERT INTO public.notifications(recipient_id, incident_id, title, body, event_key, is_read, created_at)
  VALUES (v_request.requested_by, v_request.incident_id, 'Backup request accepted',
    'A supporting station accepted your request for incident ' || left(v_request.incident_id::text, 8) || '.',
    'backup-request:' || COALESCE(v_request.request_key, p_request_id::text) || ':accepted', false, v_now)
  ON CONFLICT (event_key) WHERE event_key IS NOT NULL DO NOTHING;
  UPDATE public.profiles SET status = 'busy' WHERE id = ANY(v_assignment.assigned_officer_ids);
  UPDATE public.agency_resources SET status = 'deployed', updated_at = v_now WHERE id = ANY(v_assignment.assigned_resource_ids);
  INSERT INTO public.incident_assignment_history(incident_id, station_assignment_id, action, after_state, actor_id)
    VALUES (v_request.incident_id, v_assignment.id, 'support_team_dispatched', to_jsonb(v_assignment), p_actor_id);
  INSERT INTO public.notifications(recipient_id, incident_id, title, body, event_key, is_read, created_at)
  SELECT assigned.responder_id, v_request.incident_id,
    'Supporting assignment dispatched', 'You have been assigned to a supporting team for incident ' || left(v_request.incident_id::text, 8) || '.',
    'backup-request:' || COALESCE(v_request.request_key, p_request_id::text) || ':dispatched:' || assigned.responder_id::text,
    false, v_now
  FROM unnest(v_assignment.assigned_officer_ids) AS assigned(responder_id)
  ON CONFLICT (event_key) WHERE event_key IS NOT NULL DO NOTHING;
  RETURN jsonb_build_object('request', to_jsonb(v_request), 'assignment', to_jsonb(v_assignment));
END;
$$;

GRANT EXECUTE ON FUNCTION public.save_final_report_draft(uuid, text, jsonb, text, uuid, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.publish_final_report(uuid, integer, uuid, uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dispatch_incident_assignment(uuid, text, timestamptz, uuid, integer, uuid[], uuid, integer[], text, text, integer, boolean, boolean, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.complete_my_station_assignment(uuid, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_my_station_progress(uuid, text, numeric, numeric) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_responder_contribution(uuid, text, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_responder_report_draft(uuid, text, jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.request_incident_assistance(uuid, text, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.respond_to_backup_request(bigint, text, integer, uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.route_backup_request(bigint, integer, uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dispatch_backup_request(bigint, integer, uuid[], integer[], uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.save_final_report_draft(uuid, text, jsonb, text, uuid, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.publish_final_report(uuid, integer, uuid, uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.dispatch_incident_assignment(uuid, text, timestamptz, uuid, integer, uuid[], uuid, integer[], text, text, integer, boolean, boolean, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.complete_my_station_assignment(uuid, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.update_my_station_progress(uuid, text, numeric, numeric) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.submit_responder_contribution(uuid, text, text, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_responder_report_draft(uuid, text, jsonb, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.request_incident_assistance(uuid, text, text, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.workflow_require_actor_identity(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.respond_to_backup_request(bigint, text, integer, uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.route_backup_request(bigint, integer, uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.dispatch_backup_request(bigint, integer, uuid[], integer[], uuid) FROM PUBLIC, anon;
