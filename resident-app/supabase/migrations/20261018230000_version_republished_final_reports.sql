BEGIN;

-- Keep one current report for existing mobile/desktop readers. Every published
-- edition has an immutable snapshot, including the editions being superseded.
CREATE TABLE IF NOT EXISTS public.final_report_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  incident_id uuid NOT NULL REFERENCES public.incidents(id) ON DELETE CASCADE,
  publication_version integer NOT NULL CHECK (publication_version > 0),
  publish_operation_id uuid UNIQUE,
  published_by_user_id uuid,
  published_at timestamptz NOT NULL,
  report jsonb NOT NULL CHECK (jsonb_typeof(report)='object'),
  UNIQUE(incident_id,publication_version)
);
ALTER TABLE public.final_report_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.final_report_versions FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.final_report_versions TO authenticated,service_role;
DROP POLICY IF EXISTS dispatcher_reads_report_versions ON public.final_report_versions;
CREATE POLICY dispatcher_reads_report_versions ON public.final_report_versions FOR SELECT TO authenticated
  USING (public.workflow_actor_is_dispatcher(incident_id,auth.uid()));

INSERT INTO public.final_report_versions(incident_id,publication_version,publish_operation_id,
  published_by_user_id,published_at,report)
SELECT r.incident_id,1,r.publish_operation_id,r.completed_by_user_id,coalesce(r.completed_at,now()),to_jsonb(r)
FROM public.final_reports r
WHERE NOT EXISTS (SELECT 1 FROM public.final_report_versions v WHERE v.incident_id=r.incident_id);

DO $migration$
DECLARE
  definition text;
  start_at integer;
  end_at integer;
  original_insert text;
  insertion text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO STRICT definition FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='publish_final_report';
  IF position('final_report_versions' IN definition)=0 THEN
    definition:=replace(definition,'v_report public.final_reports%ROWTYPE;',
      'v_report public.final_reports%ROWTYPE; v_snapshot jsonb; v_publication_version integer;');
    IF position('v_snapshot jsonb' IN definition)=0 THEN RAISE EXCEPTION 'Publication declarations changed'; END IF;
    -- Old operation retries return the corresponding edition, not a newer one.
    definition:=replace(definition,'  SELECT * INTO v_report FROM public.final_reports', $retry$
  SELECT report INTO v_snapshot FROM public.final_report_versions WHERE publish_operation_id=p_operation_id;
  IF FOUND THEN
    IF v_snapshot->>'incident_id' IS DISTINCT FROM p_incident_id::text
       OR v_snapshot->>'completed_by_user_id' IS DISTINCT FROM p_publisher_id::text THEN
      RAISE EXCEPTION 'publish_operation_conflict: Operation id belongs to a different publication';
    END IF;
    RETURN v_snapshot;
  END IF;
  SELECT * INTO v_report FROM public.final_reports$retry$);
    start_at:=position('  INSERT INTO public.final_reports (' IN definition);
    end_at:=position('  UPDATE public.incidents SET status = ''closed''' IN definition);
    IF start_at=0 OR end_at<=start_at THEN RAISE EXCEPTION 'Publication insert changed'; END IF;
    original_insert:=substring(definition FROM start_at FOR end_at-start_at);
    insertion:=$publish$
  SELECT * INTO v_report FROM public.final_reports WHERE incident_id=p_incident_id FOR UPDATE;
  IF FOUND THEN
    UPDATE public.final_reports SET report_details=v_draft.draft_details,
      completed_by_user_id=p_publisher_id,completed_at=now(),
      publish_operation_id=p_operation_id,publication_override_reason=v_override
      WHERE id=v_report.id RETURNING * INTO v_report;
  ELSE
$publish$||original_insert||$publish$
  END IF;
  SELECT coalesce(max(publication_version),0)+1 INTO v_publication_version
    FROM public.final_report_versions WHERE incident_id=p_incident_id;
  INSERT INTO public.final_report_versions(incident_id,publication_version,publish_operation_id,
    published_by_user_id,published_at,report)
    VALUES(p_incident_id,v_publication_version,p_operation_id,p_publisher_id,now(),to_jsonb(v_report));
$publish$;
    definition:=substring(definition FROM 1 FOR start_at-1)||insertion||substring(definition FROM end_at);
    EXECUTE definition;
  END IF;
END $migration$;

-- A Received report can accept a note without becoming a response assignment.
DO $migration$
DECLARE definition text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO STRICT definition FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='dispatch_incident_assignment';
  IF position('review_note_assignment_conflict' IN definition)=0 THEN
    IF position('p_status IN (''resolved'',''rejected'')' IN definition)=0 THEN
      RAISE EXCEPTION 'Notes workflow changed'; END IF;
    definition:=replace(definition,'p_status IN (''resolved'',''rejected'')',
      'p_status IN (''resolved'',''rejected'',''ai_routing'')');
    definition:=replace(definition,
      'RAISE EXCEPTION ''terminal_assignment_locked: Reopen this report before changing its response assignment'';',
      'IF p_status=''ai_routing'' THEN
        RAISE EXCEPTION ''review_note_assignment_conflict: Choose Assigned before selecting a response team'';
       END IF;
       RAISE EXCEPTION ''terminal_assignment_locked: Reopen this report before changing its response assignment'';');
    EXECUTE definition;
  END IF;
END $migration$;

NOTIFY pgrst,'reload schema';
COMMIT;
