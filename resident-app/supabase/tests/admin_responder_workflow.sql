-- Run against the migrated capstone database with `supabase db query --file`.
-- Synthetic users/incidents and trigger changes are confined to this rollback
-- transaction. Outbound AI/push delivery is disabled only while fixtures run.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.incidents DISABLE TRIGGER "Trigger AI Triage";
ALTER TABLE public.notifications DISABLE TRIGGER notify_push_on_insert;

CREATE FUNCTION pg_temp.workflow_assert(p_ok boolean, p_message text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'Workflow assertion: %', p_message; END IF;
END;
$$;

CREATE FUNCTION pg_temp.workflow_fail_publication()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.report_details->>'fixture_fail' = 'true' THEN RAISE EXCEPTION 'fixture_publication_failure'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER workflow_fixture_fail_publication BEFORE INSERT ON public.final_reports
FOR EACH ROW EXECUTE FUNCTION pg_temp.workflow_fail_publication();

DO $$
DECLARE
  v_admin uuid := (SELECT id FROM public.profiles WHERE email = 'pin-admin@system.ireport.local');
  v_a1 uuid := gen_random_uuid(); v_a2 uuid := gen_random_uuid();
  v_b1 uuid := gen_random_uuid(); v_b2 uuid := gen_random_uuid();
  v_c1 uuid := gen_random_uuid(); v_desk_b uuid := gen_random_uuid();
  v_outsider uuid := gen_random_uuid();
  v_incident uuid := gen_random_uuid(); v_correction uuid := gen_random_uuid();
  v_competitor uuid := gen_random_uuid();
  v_revision integer; v_expected timestamptz; v_request bigint;
  v_result jsonb; v_repeat jsonb; v_report jsonb; v_operation uuid := gen_random_uuid();
  v_rows integer; v_history_rows integer; v_old_details jsonb;
BEGIN
  PERFORM pg_temp.workflow_assert(v_admin IS NOT NULL, 'dedicated PIN administrator exists');
  PERFORM pg_temp.workflow_assert(NOT EXISTS (SELECT 1 FROM public.agency_stations WHERE id IN (-210001,-210002,-210003)), 'fixture station IDs are unused');
  INSERT INTO public.agency_stations(id,agency_id,name,latitude,longitude,address) VALUES
    (-210001,4,'Workflow fixture A',14.112,122.955,'Daet'),
    (-210002,5,'Workflow fixture B',14.112,122.955,'Daet'),
    (-210003,4,'Workflow fixture C',14.112,122.955,'Daet');
  INSERT INTO auth.users(id,instance_id,email,aud,role,email_confirmed_at,raw_user_meta_data,created_at,updated_at)
  SELECT id,'00000000-0000-0000-0000-000000000000'::uuid,
    'workflow-fixture-' || id::text || '@example.invalid','authenticated','authenticated',now(),
    '{"display_name":"Workflow fixture","age":30}'::jsonb,now(),now()
  FROM unnest(ARRAY[v_a1,v_a2,v_b1,v_b2,v_c1,v_desk_b,v_outsider]) u(id);
  INSERT INTO public.profiles(id,email,display_name,role,agency_id,station_id,status)
  SELECT id,'workflow-fixture-' || id::text || '@example.invalid','Workflow fixture',
    CASE WHEN id=v_desk_b THEN 'Desk Officer' ELSE 'Field Officer' END,
    CASE WHEN id IN (v_b1,v_b2,v_desk_b) THEN 5 ELSE 4 END,
    CASE WHEN id IN (v_b1,v_b2,v_desk_b) THEN -210002 WHEN id=v_c1 THEN -210003 ELSE -210001 END,
    'available'
  FROM unnest(ARRAY[v_a1,v_a2,v_b1,v_b2,v_c1,v_desk_b,v_outsider]) u(id)
  ON CONFLICT(id) DO UPDATE SET role=EXCLUDED.role,agency_id=EXCLUDED.agency_id,
    station_id=EXCLUDED.station_id,status=EXCLUDED.status;
  INSERT INTO public.agency_resources(id,station_id,name,type,status) VALUES
    (-210001,-210001,'Workflow A resource','vehicle','available'),
    (-210002,-210002,'Workflow B resource','vehicle','available'),
    (-210003,-210002,'Workflow B second resource','vehicle','available');
  INSERT INTO public.incidents(id,agency_type,reporter_name,reporter_age,description,latitude,longitude,
    location_address,status,ai_status,reference_year,reference_number)
  SELECT id,'unknown','Workflow fixture',30,'Isolated workflow verification',14.112,122.955,
    'Daet','pending','completed',9999,90000+n::integer
  FROM unnest(ARRAY[v_incident,v_correction,v_competitor]) WITH ORDINALITY u(id,n);

  PERFORM set_config('request.jwt.claim.role','authenticated',true);
  PERFORM set_config('request.jwt.claim.sub',v_admin::text,true);
  SELECT updated_at INTO v_expected FROM public.incidents WHERE id=v_correction;
  BEGIN
    PERFORM public.dispatch_incident_assignment(v_correction,'assigned',v_expected,v_admin,
      -210002,ARRAY[v_b2],v_b2,ARRAY[-210003],p_agency_type=>'pnp');
    RAISE EXCEPTION 'Expected station ownership rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'station_agency_mismatch:%' THEN RAISE; END IF;
  END;
  PERFORM pg_temp.workflow_assert((SELECT status='available' FROM public.profiles WHERE id=v_b2), 'rejected dispatch preserves officer availability');
  PERFORM pg_temp.workflow_assert((SELECT status='available' FROM public.agency_resources WHERE id=-210003), 'rejected dispatch preserves resource availability');
  PERFORM pg_temp.workflow_assert(NOT EXISTS (SELECT 1 FROM public.incident_station_assignments WHERE incident_id=v_correction), 'rejected dispatch creates no assignment');
  PERFORM public.dispatch_incident_assignment(v_correction,'assigned',v_expected,v_admin,
    -210002,ARRAY[v_b2],v_b2,ARRAY[-210003],p_agency_type=>'bfp');
  PERFORM pg_temp.workflow_assert((SELECT agency_type='bfp' FROM public.incidents WHERE id=v_correction), 'selected agency classifies unknown incident');
  SELECT updated_at INTO v_expected FROM public.incidents WHERE id=v_competitor;
  BEGIN
    PERFORM public.dispatch_incident_assignment(v_competitor,'assigned',v_expected,v_admin,
      -210002,ARRAY[v_b2],v_b2,ARRAY[-210003],p_agency_type=>'bfp');
    RAISE EXCEPTION 'Expected competing dispatch rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'officer_unavailable:%' AND SQLERRM NOT LIKE 'assignment_conflict:%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.dispatch_incident_assignment(v_correction,'assigned',v_expected-interval '1 second',v_admin,
      -210002,ARRAY[v_b2],v_b2,ARRAY[-210003],p_agency_type=>'bfp');
    RAISE EXCEPTION 'Expected stale revision rejection';
  EXCEPTION WHEN serialization_failure THEN NULL;
  END;

  SELECT updated_at INTO v_expected FROM public.incidents WHERE id=v_incident;
  PERFORM public.dispatch_incident_assignment(v_incident,'assigned',v_expected,v_admin,
    -210001,ARRAY[v_a1,v_a2],v_a1,ARRAY[-210001],p_agency_type=>'pnp');
  INSERT INTO public.incident_assignment_history(incident_id,to_status,reason,changed_by)
  VALUES(v_incident,'assigned','legacy_fixture_write',v_admin);
  PERFORM pg_temp.workflow_assert(EXISTS (SELECT 1 FROM public.incident_assignment_history
    WHERE incident_id=v_incident AND action='legacy_fixture_write' AND after_state->>'status'='assigned'), 'legacy history writes remain compatible');

  PERFORM set_config('request.jwt.claim.sub',v_a1::text,true);
  v_result := public.request_incident_assistance(v_incident,NULL,v_incident::text || ':' || v_a1::text || ':backup','{"location":"Daet"}');
  v_request := (v_result->>'id')::bigint;
  v_repeat := public.request_incident_assistance(v_incident,NULL,v_incident::text || ':' || v_a1::text || ':backup','{"location":"Daet"}');
  PERFORM pg_temp.workflow_assert(v_repeat->>'id'=v_result->>'id', 'assistance retry returns same request');
  PERFORM set_config('request.jwt.claim.sub',v_admin::text,true);
  PERFORM public.route_backup_request(v_request,-210002,v_admin);
  PERFORM public.route_backup_request(v_request,-210002,v_admin);
  PERFORM pg_temp.workflow_assert((SELECT status='pending' AND routing_state='station_selected' AND target_station_id=-210002
    FROM public.backup_requests WHERE id=v_request), 'routing precedes receiving-station acceptance');
  PERFORM pg_temp.workflow_assert((SELECT count(*)=1 FROM public.notifications WHERE incident_id=v_incident
    AND recipient_id=v_desk_b AND title='Incoming station assistance request'), 'routing retry does not duplicate notification');
  PERFORM set_config('request.jwt.claim.sub',v_desk_b::text,true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_rows FROM public.incidents WHERE id=v_incident;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.workflow_assert(v_rows=1, 'receiving dispatcher can open routed incident');
  PERFORM public.respond_to_backup_request(v_request,'accepted',-210002,v_desk_b);
  PERFORM pg_temp.workflow_assert(NOT EXISTS (SELECT 1 FROM public.incident_station_assignments
    WHERE incident_id=v_incident AND station_id=-210002), 'acceptance does not dispatch personnel');
  v_result := public.dispatch_backup_request(v_request,-210002,ARRAY[v_b1],ARRAY[-210002],v_desk_b);
  v_repeat := public.dispatch_backup_request(v_request,-210002,ARRAY[v_b1],ARRAY[-210002],v_desk_b);
  PERFORM pg_temp.workflow_assert(v_result->'assignment'->>'id'=v_repeat->'assignment'->>'id', 'dispatch retry returns same supporting assignment');
  PERFORM set_config('request.jwt.claim.sub',v_b1::text,true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_rows FROM public.incident_station_assignments WHERE incident_id=v_incident AND agency_id=5;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.workflow_assert(v_rows=1, 'BFP responder reads participating BFP assignment on PNP incident');
  PERFORM public.update_my_station_progress(v_incident,'in_progress',14.112,122.955);
  PERFORM pg_temp.workflow_assert((SELECT status='in_progress' FROM public.incident_station_assignments
    WHERE incident_id=v_incident AND station_id=-210002), 'supporting team arrival updates its progress');

  PERFORM set_config('request.jwt.claim.sub',v_outsider::text,true);
  BEGIN
    PERFORM public.save_responder_report_draft(v_incident,'pnp','{"narrative":"unauthorized"}');
    RAISE EXCEPTION 'Expected unauthorized draft rejection';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.submit_responder_contribution(v_incident,'PNP','unauthorized','{"narrative":"unauthorized"}');
    RAISE EXCEPTION 'Expected unauthorized submission rejection';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claim.sub',v_admin::text,true);
  SELECT revision INTO v_revision FROM public.save_final_report_draft(v_incident,'pnp','{"summary":"Dispatcher edits"}', 'draft',v_admin,0);
  BEGIN
    PERFORM public.save_final_report_draft(v_incident,'pnp','{"summary":"Stale edit"}', 'draft',v_admin,0);
    RAISE EXCEPTION 'Expected stale draft revision rejection';
  EXCEPTION WHEN serialization_failure THEN NULL;
  END;
  SELECT revision INTO v_revision FROM public.save_final_report_draft(v_incident,'pnp','{"summary":"Dispatcher edits"}', 'ready_for_review',v_admin,v_revision);
  BEGIN
    PERFORM public.publish_final_report(v_incident,v_revision,v_operation,v_admin);
    RAISE EXCEPTION 'Expected unfinished assignments rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'unfinished_assignments:%' THEN RAISE; END IF;
  END;
  PERFORM set_config('request.jwt.claim.sub',v_a1::text,true);
  BEGIN
    PERFORM public.submit_responder_contribution(v_incident,'PNP','empty','{}');
    RAISE EXCEPTION 'Expected empty contribution rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'Report documentation cannot be empty' THEN RAISE; END IF;
  END;
  PERFORM public.save_responder_report_draft(v_incident,'pnp','{"narrative":"Responder A1 draft"}');
  PERFORM set_config('request.jwt.claim.sub',v_a2::text,true);
  PERFORM public.save_responder_report_draft(v_incident,'pnp','{"narrative":"Responder A2 draft"}');
  PERFORM set_config('request.jwt.claim.sub',v_a1::text,true);
  v_old_details := '{"narrative":"A1 evidence","timestamp":"first attempt","media_urls":["fixture.jpg"],"suspects_data":[{"name":"Fixture"}]}'::jsonb;
  v_report := public.submit_responder_contribution(v_incident,'PNP','A1 contribution',v_old_details);
  v_repeat := public.submit_responder_contribution(v_incident,'PNP','A1 contribution',jsonb_set(v_old_details,'{timestamp}','"retry attempt"'));
  PERFORM pg_temp.workflow_assert(v_report->'report'->>'id'=v_repeat->'report'->>'id', 'lost-response retry accepts regenerated timestamp');
  PERFORM pg_temp.workflow_assert((SELECT details=v_old_details FROM public.unit_reports WHERE incident_id=v_incident AND responder_id=v_a1), 'retry never rewrites committed contribution or structured evidence');
  PERFORM pg_temp.workflow_assert((SELECT count(*)=1 FROM public.unit_reports WHERE incident_id=v_incident AND responder_id=v_a1), 'retry creates no duplicate report');
  PERFORM pg_temp.workflow_assert(NOT EXISTS (SELECT 1 FROM public.responder_report_drafts WHERE incident_id=v_incident AND author_id=v_a1)
    AND EXISTS (SELECT 1 FROM public.responder_report_drafts WHERE incident_id=v_incident AND author_id=v_a2), 'submission deletes only its authors draft');
  PERFORM pg_temp.workflow_assert((SELECT draft_details->>'summary'='Dispatcher edits' FROM public.final_report_drafts WHERE incident_id=v_incident), 'dispatcher edits survive responder autosave and submission');
  BEGIN
    PERFORM public.save_responder_report_draft(v_incident,'pnp','{"narrative":"late autosave"}');
    RAISE EXCEPTION 'Expected completed-responder autosave rejection';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claim.sub',v_b1::text,true);
  BEGIN
    PERFORM public.submit_responder_contribution(v_incident,'PNP','wrong form','{"narrative":"wrong agency"}');
    RAISE EXCEPTION 'Expected report agency mismatch';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM public.submit_responder_contribution(v_incident,'BFP','BFP contribution','{"fireLocation":"Fixture"}');
  PERFORM pg_temp.workflow_assert((SELECT status='completed' FROM public.incident_station_assignments WHERE incident_id=v_incident AND station_id=-210002)
    AND (SELECT status<>'completed' FROM public.incident_station_assignments WHERE incident_id=v_incident AND station_id=-210001)
    AND (SELECT status<>'resolved' FROM public.incidents WHERE id=v_incident), 'support completion preserves unfinished lead work');

  PERFORM set_config('request.jwt.claim.sub',v_admin::text,true);
  SELECT updated_at INTO v_expected FROM public.incidents WHERE id=v_incident;
  PERFORM public.dispatch_incident_assignment(v_incident,'in_progress',v_expected,v_admin,
    -210003,ARRAY[v_c1],v_c1,ARRAY[]::integer[],p_transfer_lead=>true,p_agency_type=>'pnp');
  PERFORM pg_temp.workflow_assert((SELECT role='supporting' AND v_a1=ANY(completed_officer_ids) FROM public.incident_station_assignments
    WHERE incident_id=v_incident AND station_id=-210001), 'transfer preserves previous team and submitted contribution');
  PERFORM pg_temp.workflow_assert((SELECT role='supporting' AND status='completed' FROM public.incident_station_assignments
    WHERE incident_id=v_incident AND station_id=-210002), 'transfer preserves other supporting station');
  PERFORM pg_temp.workflow_assert((SELECT status='busy' FROM public.profiles WHERE id=v_a2), 'transferred ongoing team remains unavailable');
  PERFORM set_config('request.jwt.claim.sub',v_a2::text,true);
  PERFORM public.submit_responder_contribution(v_incident,'PNP','A2 contribution','{"narrative":"Different responder"}');
  PERFORM pg_temp.workflow_assert((SELECT count(*)=2 FROM public.unit_reports WHERE incident_id=v_incident AND responder_id IN (v_a1,v_a2)), 'two responders preserve different contributions');
  PERFORM set_config('request.jwt.claim.sub',v_c1::text,true);
  PERFORM public.submit_responder_contribution(v_incident,'PNP','New lead contribution','{"narrative":"Field operations complete"}');
  PERFORM pg_temp.workflow_assert((SELECT status='resolved' FROM public.incidents WHERE id=v_incident), 'all station completions resolve field operations');
  PERFORM set_config('request.jwt.claim.sub',v_admin::text,true);
  SELECT revision INTO v_revision FROM public.save_final_report_draft(v_incident,'pnp',
    '{"summary":"Reviewed after field resolution","fixture_fail":true}', 'ready_for_review',v_admin,v_revision);
  PERFORM pg_temp.workflow_assert((SELECT draft_details->>'summary'='Reviewed after field resolution' FROM public.final_report_drafts
    WHERE incident_id=v_incident), 'resolved incident remains documentable');
  BEGIN
    PERFORM public.publish_final_report(v_incident,v_revision,v_operation,v_admin);
    RAISE EXCEPTION 'Expected publication write failure';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'fixture_publication_failure' THEN RAISE; END IF;
  END;
  PERFORM pg_temp.workflow_assert((SELECT status='resolved' FROM public.incidents WHERE id=v_incident)
    AND (SELECT status='ready_for_review' AND revision=v_revision FROM public.final_report_drafts WHERE incident_id=v_incident)
    AND NOT EXISTS (SELECT 1 FROM public.final_reports WHERE incident_id=v_incident), 'publication failure rolls back whole operation and retains draft');
  DROP TRIGGER workflow_fixture_fail_publication ON public.final_reports;
  v_result := public.publish_final_report(v_incident,v_revision,v_operation,v_admin);
  v_repeat := public.publish_final_report(v_incident,v_revision,v_operation,v_admin);
  PERFORM pg_temp.workflow_assert(v_result->>'id'=v_repeat->>'id', 'publication retry returns existing report');
  PERFORM pg_temp.workflow_assert((SELECT count(*)=1 FROM public.final_reports WHERE incident_id=v_incident)
    AND (SELECT status='closed' FROM public.incidents WHERE id=v_incident)
    AND (SELECT status='published' FROM public.final_report_drafts WHERE incident_id=v_incident), 'official publication closes atomically');
  SELECT count(*) INTO v_history_rows FROM public.incident_status_history WHERE incident_id=v_incident AND status='closed';
  PERFORM pg_temp.workflow_assert(v_history_rows=1, 'publication records closure history once');
  PERFORM set_config('request.jwt.claim.sub',v_a1::text,true);
  v_repeat := public.submit_responder_contribution(v_incident,'PNP','A1 retry after closure',jsonb_set(v_old_details,'{timestamp}','"after closure"'));
  PERFORM pg_temp.workflow_assert(v_report->'report'->>'id'=v_repeat->'report'->>'id', 'submission retry remains successful after official closure');

  -- Independent normal single-station journey, including empty publication validation.
  PERFORM set_config('request.jwt.claim.sub',v_b2::text,true);
  PERFORM public.update_my_station_progress(v_correction,'in_progress',14.112,122.955);
  PERFORM public.save_responder_report_draft(v_correction,'bfp','{"fireLocation":"Fixture fire"}');
  PERFORM public.submit_responder_contribution(v_correction,'BFP','Single station','{"fireLocation":"Fixture fire"}');
  PERFORM pg_temp.workflow_assert((SELECT status='resolved' FROM public.incidents WHERE id=v_correction), 'single station completion resolves field work');
  PERFORM set_config('request.jwt.claim.sub',v_admin::text,true);
  SELECT revision INTO v_revision FROM public.save_final_report_draft(v_correction,'bfp','{}','ready_for_review',v_admin,0);
  BEGIN
    PERFORM public.publish_final_report(v_correction,v_revision,gen_random_uuid(),v_admin);
    RAISE EXCEPTION 'Expected empty publication rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'Report documentation is incomplete' THEN RAISE; END IF;
  END;
  SELECT revision INTO v_revision FROM public.save_final_report_draft(v_correction,'bfp','{"summary":"Single station reviewed"}','ready_for_review',v_admin,v_revision);
  PERFORM public.publish_final_report(v_correction,v_revision,gen_random_uuid(),v_admin);
  PERFORM pg_temp.workflow_assert((SELECT status='closed' FROM public.incidents WHERE id=v_correction), 'single station publication closes incident');
END;
$$;
ROLLBACK;
SELECT 'Admin/Responder workflow rollback fixtures passed' AS result;
