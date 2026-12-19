BEGIN;
-- Disable external notification triggers only in this rolled-back test transaction.
SET LOCAL session_replication_role=replica;
SELECT set_config('test.desk',(SELECT id::text FROM profiles WHERE login_username='mdrrmodesk'),true);
SELECT set_config('test.chief',(SELECT id::text FROM profiles WHERE login_username='mdrrmochief'),true);
SELECT set_config('test.incident',(SELECT id::text FROM incidents WHERE incident_reference='INC-2026-00224'),true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE actor uuid; roster jsonb; result jsonb; incident uuid:=current_setting('test.incident')::uuid;
 base integer; rejected boolean;
BEGIN
 FOREACH actor IN ARRAY ARRAY[current_setting('test.desk')::uuid,current_setting('test.chief')::uuid] LOOP
  PERFORM set_config('request.jwt.claims',json_build_object('sub',actor,'role','authenticated')::text,true);
  roster:=get_dispatch_responders('mdrrmo',actor);
  IF jsonb_array_length(roster)=0 OR EXISTS(SELECT 1 FROM jsonb_array_elements(roster) p WHERE p->>'role'<>'Field Officer' OR (p->>'station_id')::integer<>7) THEN
   RAISE EXCEPTION 'Station staff cannot read the correct responder roster'; END IF;
  IF get_dispatch_responders('bfp',actor)<>'[]'::jsonb THEN RAISE EXCEPTION 'Cross-agency roster leak'; END IF;
  IF NOT EXISTS(SELECT 1 FROM profiles WHERE role='Field Officer' AND station_id=7) THEN
   RAISE EXCEPTION 'Older builds still cannot read the station roster'; END IF;
 END LOOP;
 actor:=current_setting('test.desk')::uuid;
 PERFORM set_config('request.jwt.claims',json_build_object('sub',actor,'role','authenticated')::text,true);
 base:=(get_incident_priority(incident,actor)->>'revision')::integer;
 result:=set_incident_priority(incident,actor,base,'immediate_review','Regression check; transaction will roll back');
 IF result->>'source'<>'staff' OR result->>'effective_priority'<>'immediate_review' THEN RAISE EXCEPTION 'Staff priority was not recorded separately'; END IF;
 IF NOT EXISTS(SELECT 1 FROM chief_incident_reviews WHERE incident_id=incident AND status IN ('pending','acknowledged') AND lead_chief_id=current_setting('test.chief')::uuid) THEN
  RAISE EXCEPTION 'Immediate priority did not reach the station Chief'; END IF;
 rejected:=false;
 BEGIN PERFORM set_incident_priority(incident,actor,base,'urgent_review','Conflicting old decision');
 EXCEPTION WHEN serialization_failure THEN rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'Stale priority revision accepted'; END IF;
 rejected:=false;
 BEGIN PERFORM set_incident_priority(incident,current_setting('test.chief')::uuid,base+1,'urgent_review','Actor mismatch must be rejected');
 EXCEPTION WHEN insufficient_privilege THEN rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'Forged actor accepted'; END IF;
 PERFORM set_incident_priority(incident,actor,base+1,'urgent_review','Staff reviewed the current conditions');
 IF EXISTS(SELECT 1 FROM chief_incident_reviews WHERE incident_id=incident AND status<>'completed') THEN
  RAISE EXCEPTION 'Priority change did not close the obsolete Chief alert'; END IF;
 result:=set_incident_priority(incident,actor,base+2,'use_ai','Return to the unchanged AI assessment');
 IF result->>'source'<>'ai' THEN RAISE EXCEPTION 'AI suggestion could not be restored'; END IF;
END $$;
ROLLBACK;
SELECT 'Passed: Chief/desk roster, legacy reads, station scope, priority, Chief escalation, revision and actor guards; all test writes rolled back' AS result;
