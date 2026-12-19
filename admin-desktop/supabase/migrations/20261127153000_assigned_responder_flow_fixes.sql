BEGIN;

-- =============================================================================
-- 1. Push notification delivery claims: allow service_role + authenticated
-- =============================================================================
CREATE OR REPLACE FUNCTION public.claim_notification_push_delivery(
  p_notification_id BIGINT,
  p_token TEXT,
  p_app_type TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  affected INTEGER;
  v_app_type TEXT := COALESCE(NULLIF(btrim(p_app_type), ''), 'responder');
BEGIN
  IF auth.uid() IS NULL AND COALESCE(auth.role(), '') <> 'service_role' THEN
    RETURN FALSE;
  END IF;

  INSERT INTO public.notification_push_deliveries
    (notification_id, token, app_type)
  VALUES
    (p_notification_id, p_token, v_app_type)
  ON CONFLICT (notification_id, token, app_type) DO NOTHING;

  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected > 0 THEN
    RETURN TRUE;
  END IF;

  UPDATE public.notification_push_deliveries
  SET status = 'processing',
      attempts = attempts + 1,
      locked_at = NOW(),
      last_error = NULL
  WHERE notification_id = p_notification_id
    AND token = p_token
    AND app_type = v_app_type
    AND status = 'retry'
    AND available_at <= NOW();

  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected > 0 THEN
    RETURN TRUE;
  END IF;

  UPDATE public.notification_push_deliveries
  SET status = 'processing',
      attempts = attempts + 1,
      locked_at = NOW(),
      last_error = NULL
  WHERE notification_id = p_notification_id
    AND token = p_token
    AND app_type = v_app_type
    AND status = 'processing'
    AND locked_at < NOW() - INTERVAL '10 minutes';

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected > 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_notification_push_delivery(
  p_notification_id BIGINT,
  p_token TEXT,
  p_app_type TEXT,
  p_success BOOLEAN,
  p_error TEXT DEFAULT NULL,
  p_retry_delay_seconds INTEGER DEFAULT 60
)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.notification_push_deliveries
  SET status = CASE WHEN p_success THEN 'sent' ELSE 'retry' END,
      sent_at = CASE WHEN p_success THEN NOW() ELSE NULL END,
      available_at = CASE
        WHEN p_success THEN NOW()
        ELSE NOW() + MAKE_INTERVAL(secs => GREATEST(p_retry_delay_seconds, 30))
      END,
      last_error = CASE WHEN p_success THEN NULL ELSE LEFT(p_error, 1000) END
  WHERE notification_id = p_notification_id
    AND token = p_token
    AND app_type = COALESCE(NULLIF(btrim(p_app_type), ''), 'responder')
    AND status = 'processing'
    AND (auth.uid() IS NOT NULL OR COALESCE(auth.role(), '') = 'service_role');
$$;

REVOKE ALL ON FUNCTION public.claim_notification_push_delivery(BIGINT, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.complete_notification_push_delivery(BIGINT, TEXT, TEXT, BOOLEAN, TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_notification_push_delivery(BIGINT, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.complete_notification_push_delivery(BIGINT, TEXT, TEXT, BOOLEAN, TEXT, INTEGER) TO authenticated, service_role;

-- =============================================================================
-- 2. Server-side FCM / Expo push trigger using real push_tokens.app_type,
--    recipient_id, chat_scope, and shared notification_push_deliveries dedup
-- =============================================================================
CREATE OR REPLACE FUNCTION public.send_push_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  token_rec RECORD;
  request_body JSONB;
  edge_url TEXT := 'https://agghqjkyzpkxvlvurjpj.functions.supabase.co/send-fcm';
  v_app_type TEXT;
  v_chat_scope TEXT;
  v_claimed INTEGER;
BEGIN
  v_chat_scope := CASE
    WHEN lower(coalesce(NEW.title, '')) IN ('team chat message', 'team chat') THEN 'team'
    WHEN lower(coalesce(NEW.title, '')) IN ('resident message', 'dispatcher message', 'responder message') THEN 'resident'
    ELSE ''
  END;

  FOR token_rec IN
    SELECT token, platform, app_type
    FROM public.push_tokens
    WHERE user_id = NEW.recipient_id
      AND token IS NOT NULL
      AND length(btrim(token)) > 0
  LOOP
    v_app_type := COALESCE(NULLIF(lower(btrim(token_rec.app_type)), ''), 'responder');

    -- Deduplicate across DB trigger and Admin PushNotificationService
    INSERT INTO public.notification_push_deliveries (notification_id, token, app_type, status, locked_at)
    VALUES (NEW.id, token_rec.token, v_app_type, 'processing', NOW())
    ON CONFLICT (notification_id, token, app_type) DO NOTHING;

    GET DIAGNOSTICS v_claimed = ROW_COUNT;
    IF v_claimed = 0 THEN
      CONTINUE;
    END IF;

    BEGIN
      IF token_rec.token NOT LIKE 'ExponentPushToken%'
         AND (token_rec.platform IS NULL OR lower(token_rec.platform) = 'android') THEN
        request_body := jsonb_build_object(
          'token', token_rec.token,
          'title', COALESCE(NEW.title, 'Notification'),
          'body', COALESCE(NEW.body, ''),
          'app_type', v_app_type,
          'data', jsonb_build_object(
            'incident_id', COALESCE(NEW.incident_id::text, ''),
            'notification_id', NEW.id::text,
            'recipient_id', NEW.recipient_id::text,
            'app_type', v_app_type,
            'chat_scope', v_chat_scope,
            'title', COALESCE(NEW.title, 'Notification'),
            'body', COALESCE(NEW.body, '')
          )
        );

        PERFORM net.http_post(
          url := edge_url,
          headers := '{"Content-Type":"application/json","x-edge-secret":"edge_fcm_9Xq1kS2kPpR6wYz"}'::jsonb,
          body := request_body
        );
      ELSE
        request_body := jsonb_build_object(
          'to', token_rec.token,
          'title', COALESCE(NEW.title, 'Notification'),
          'body', COALESCE(NEW.body, ''),
          'sound', 'default',
          'priority', 'high',
          'channelId', 'ireport_notifications',
          'data', jsonb_build_object(
            'incident_id', COALESCE(NEW.incident_id::text, ''),
            'notification_id', NEW.id::text,
            'recipient_id', NEW.recipient_id::text,
            'chat_scope', v_chat_scope
          )
        );

        PERFORM net.http_post(
          url := 'https://exp.host/--/api/v2/push/send',
          headers := '{"Content-Type":"application/json"}'::jsonb,
          body := request_body
        );
      END IF;

      UPDATE public.notification_push_deliveries
      SET status = 'sent', sent_at = NOW(), last_error = NULL
      WHERE notification_id = NEW.id AND token = token_rec.token AND app_type = v_app_type;

      IF to_regclass('public.push_notification_log') IS NOT NULL THEN
        INSERT INTO public.push_notification_log (notification_id, recipient_id, push_token, success)
        VALUES (NEW.id, NEW.recipient_id, token_rec.token, true);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.notification_push_deliveries
      SET status = 'retry', available_at = NOW() + INTERVAL '30 seconds', last_error = LEFT(SQLERRM, 1000)
      WHERE notification_id = NEW.id AND token = token_rec.token AND app_type = v_app_type;

      IF to_regclass('public.push_notification_log') IS NOT NULL THEN
        INSERT INTO public.push_notification_log (notification_id, recipient_id, push_token, success, error_message)
        VALUES (NEW.id, NEW.recipient_id, token_rec.token, false, LEFT(SQLERRM, 1000));
      END IF;
    END;
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS notify_push_on_insert ON public.notifications;
CREATE TRIGGER notify_push_on_insert
AFTER INSERT ON public.notifications
FOR EACH ROW
EXECUTE FUNCTION public.send_push_notification();

-- =============================================================================
-- 3. Officer assignment, lead handover, unassignment, team chat & release alerts
-- =============================================================================
CREATE OR REPLACE FUNCTION public.notify_officers_on_assignment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_team_dispatch boolean;
  v_pending_team_dispatch boolean;
  v_old_officers uuid[] := coalesce(OLD.assigned_officer_ids, '{}'::uuid[]);
  v_new_officers uuid[] := coalesce(NEW.assigned_officer_ids, '{}'::uuid[]);
  v_added_recipients uuid[] := '{}'::uuid[];
  v_removed_recipients uuid[] := '{}'::uuid[];
  v_officer_id uuid;
  v_code text := '#' || substring(NEW.id::text, 1, 8);
BEGIN
  v_pending_team_dispatch := (
    lower(coalesce(NEW.agency_type, '')) = 'bfp'
      AND coalesce(current_setting('ireport.bfp_engine_dispatch', true) = NEW.id::text, false)
  ) OR (
    lower(coalesce(NEW.agency_type, '')) = 'pnp'
      AND coalesce(current_setting('ireport.pnp_patrol_dispatch', true) = NEW.id::text, false)
  );

  v_is_team_dispatch := EXISTS (
    SELECT 1 FROM public.incident_station_assignments a
    WHERE a.incident_id = NEW.id AND a.station_id = NEW.assigned_station_id
      AND a.role = 'lead'
      AND ((lower(coalesce(NEW.agency_type, '')) = 'bfp' AND a.bfp_engine_number IS NOT NULL)
        OR (lower(coalesce(NEW.agency_type, '')) = 'pnp' AND a.pnp_team_number IS NOT NULL))
  );

  IF v_pending_team_dispatch OR v_is_team_dispatch THEN
    -- Preset team dispatches (BFP engine / PNP patrol team) notify only the lead.
    IF NEW.assigned_officer_id IS NOT NULL AND (
      NEW.assigned_officer_id IS DISTINCT FROM OLD.assigned_officer_id
      OR (v_pending_team_dispatch AND NOT v_is_team_dispatch)
      OR (NEW.assigned_resource_ids IS DISTINCT FROM OLD.assigned_resource_ids AND OLD.assigned_officer_id IS NULL)
    ) THEN
      v_added_recipients := ARRAY[NEW.assigned_officer_id];
    END IF;
    IF OLD.assigned_officer_id IS NOT NULL AND OLD.assigned_officer_id IS DISTINCT FROM NEW.assigned_officer_id THEN
      v_removed_recipients := ARRAY[OLD.assigned_officer_id];
    END IF;
  ELSE
    -- Manual / MDRRMO dispatch: diff added vs removed officers + lead handovers.
    SELECT coalesce(array_agg(DISTINCT u), '{}'::uuid[]) INTO v_added_recipients
    FROM (
      SELECT x AS u FROM unnest(v_new_officers) x WHERE NOT (x = ANY(v_old_officers))
      UNION
      SELECT NEW.assigned_officer_id AS u
      WHERE NEW.assigned_officer_id IS NOT NULL
        AND NEW.assigned_officer_id IS DISTINCT FROM OLD.assigned_officer_id
    ) added;

    SELECT coalesce(array_agg(DISTINCT x), '{}'::uuid[]) INTO v_removed_recipients
    FROM unnest(v_old_officers) x
    WHERE NOT (x = ANY(v_new_officers));
  END IF;

  FOREACH v_officer_id IN ARRAY v_added_recipients LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.notifications
      WHERE recipient_id = v_officer_id AND incident_id = NEW.id
        AND title = 'New Incident Assignment'
        AND created_at > now() - interval '10 seconds'
    ) THEN
      INSERT INTO public.notifications (recipient_id, incident_id, title, body, created_at)
      VALUES (
        v_officer_id,
        NEW.id,
        'New Incident Assignment',
        'You have been assigned to incident ' || v_code || ' - ' || coalesce(NEW.description, ''),
        now()
      );
    END IF;
  END LOOP;

  FOREACH v_officer_id IN ARRAY v_removed_recipients LOOP
    INSERT INTO public.notifications (recipient_id, incident_id, title, body, created_at)
    VALUES (
      v_officer_id,
      NEW.id,
      'Assignment Updated',
      'Your assignment on incident ' || v_code || ' was updated by dispatch.',
      now()
    );
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_officer_assignment_change ON public.incidents;
CREATE TRIGGER on_officer_assignment_change
AFTER UPDATE ON public.incidents
FOR EACH ROW
WHEN (
  OLD.assigned_officer_ids IS DISTINCT FROM NEW.assigned_officer_ids
  OR OLD.assigned_officer_id IS DISTINCT FROM NEW.assigned_officer_id
  OR OLD.assigned_resource_ids IS DISTINCT FROM NEW.assigned_resource_ids
)
EXECUTE FUNCTION public.notify_officers_on_assignment();

-- Emit 'Team chat message' notifications from send_incident_team_message
CREATE OR REPLACE FUNCTION public.send_incident_team_message(
  p_incident_id uuid,
  p_client_message_id uuid,
  p_body text,
  p_actor_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  actor uuid := team_chat_actor(p_actor_id);
  p profiles%rowtype;
  result uuid;
  old_incident uuid;
  inserted_new boolean := false;
  recipient record;
  v_preview text;
BEGIN
  IF NOT can_access_incident_team_chat(p_incident_id, actor) THEN
    RAISE EXCEPTION 'This incident is not assigned to your team' USING ERRCODE = '42501';
  END IF;
  SELECT id, incident_id INTO result, old_incident
  FROM incident_team_messages
  WHERE sender_id = actor AND client_message_id = p_client_message_id;
  IF FOUND THEN
    IF old_incident <> p_incident_id THEN RAISE EXCEPTION 'Message key belongs to another incident'; END IF;
    RETURN result;
  END IF;
  IF p_client_message_id IS NULL OR p_body IS NULL OR length(btrim(p_body)) NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'Enter a message of 1 to 2000 characters';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM incidents WHERE id = p_incident_id AND status NOT IN ('closed', 'rejected', 'cancelled')) THEN
    RAISE EXCEPTION 'This incident chat is read only';
  END IF;
  SELECT * INTO p FROM profiles WHERE id = actor;
  IF p.role = 'Field Officer' AND NOT EXISTS (
    SELECT 1 FROM incident_station_assignments a
    WHERE a.incident_id = p_incident_id AND a.station_id = p.station_id
      AND actor = ANY(a.assigned_officer_ids)
      AND a.status IN ('accepted', 'assigned', 'in_progress')
      AND a.operational_released_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Your team has been released; chat is read only';
  END IF;

  INSERT INTO incident_team_messages(incident_id, sender_id, sender_name, sender_role, station_name, was_lead, body, client_message_id)
  VALUES (
    p_incident_id, actor, coalesce(nullif(p.display_name, ''), 'Staff'), p.role,
    (SELECT name FROM agency_stations WHERE id = p.station_id),
    EXISTS (SELECT 1 FROM incidents WHERE id = p_incident_id AND assigned_officer_id = actor),
    btrim(p_body), p_client_message_id
  )
  ON CONFLICT (sender_id, client_message_id) DO NOTHING
  RETURNING id INTO result;

  IF result IS NOT NULL THEN
    inserted_new := true;
  ELSE
    SELECT id INTO result FROM incident_team_messages
    WHERE sender_id = actor AND client_message_id = p_client_message_id AND incident_id = p_incident_id;
  END IF;
  IF result IS NULL THEN RAISE EXCEPTION 'Message key conflict'; END IF;

  IF inserted_new THEN
    v_preview := coalesce(nullif(p.display_name, ''), 'Staff') || ': ' || left(btrim(p_body), 120);
    FOR recipient IN
      SELECT DISTINCT pr.id
      FROM public.profiles pr
      WHERE pr.id <> actor
        AND NOT coalesce(pr.account_disabled, false)
        AND (
          (pr.role IN ('Chief', 'Desk Officer', 'DeskOfficer') AND (
            pr.station_id = (SELECT assigned_station_id FROM public.incidents WHERE id = p_incident_id)
            OR EXISTS (
              SELECT 1 FROM public.incident_station_assignments a
              WHERE a.incident_id = p_incident_id AND a.station_id = pr.station_id
                AND a.status IN ('accepted', 'assigned', 'in_progress') AND a.operational_released_at IS NULL
            )
          ))
          OR (pr.role = 'Field Officer' AND EXISTS (
            SELECT 1 FROM public.incident_station_assignments a
            JOIN public.incidents inc ON inc.id = a.incident_id
            WHERE a.incident_id = p_incident_id AND a.station_id = pr.station_id
              AND pr.id = ANY(a.assigned_officer_ids)
              AND a.status IN ('accepted', 'assigned', 'in_progress')
              AND a.operational_released_at IS NULL
              AND (
                (a.bfp_engine_number IS NULL AND a.pnp_team_number IS NULL)
                OR inc.assigned_officer_id = pr.id
              )
          ))
        )
    LOOP
      INSERT INTO public.notifications (recipient_id, incident_id, title, body, is_read, event_key, created_at)
      VALUES (
        recipient.id, p_incident_id, 'Team chat message', v_preview, false,
        'incident:' || p_incident_id::text || ':teamchat:' || result::text || ':' || recipient.id::text,
        now()
      )
      ON CONFLICT DO NOTHING;
    END LOOP;
  END IF;

  RETURN result;
END;
$$;

-- Notify officers when their station team is explicitly released
DO $migration$
DECLARE
  v_def text;
  v_marker text := '  INSERT INTO public.incident_assignment_history(incident_id,station_assignment_id,action,before_state,after_state,actor_id,notes)';
  v_notify text := $sql$  INSERT INTO public.notifications (recipient_id, incident_id, title, body, created_at)
    SELECT oid, a.incident_id, 'Team Released',
      'Your team has been released from incident #' || substring(a.incident_id::text, 1, 8) || '.', now()
    FROM unnest(COALESCE(a.assigned_officer_ids, '{}'::uuid[])) AS oid
    WHERE (a.bfp_engine_number IS NULL AND a.pnp_team_number IS NULL)
       OR oid = (SELECT assigned_officer_id FROM public.incidents WHERE id = a.incident_id);
$sql$;
BEGIN
  SELECT replace(pg_get_functiondef(oid), chr(13), '') INTO STRICT v_def
  FROM pg_proc WHERE oid = 'public.release_station_operational_team(bigint,integer,uuid,text)'::regprocedure;
  IF strpos(v_def, 'Team Released') = 0 AND strpos(v_def, v_marker) > 0 THEN
    v_def := replace(v_def, v_marker, v_notify || v_marker);
    EXECUTE v_def;
  END IF;
END $migration$;

-- =============================================================================
-- 4. Multi-officer team completion, early-release unblocking, assignment order
-- =============================================================================
CREATE OR REPLACE FUNCTION public.get_my_field_report_permission(p_incident_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  actor uuid := auth.uid();
  i incidents%ROWTYPE;
  a incident_station_assignments%ROWTYPE;
  member boolean := false;
  lead boolean := false;
  primary_lead boolean := false;
  active_member boolean := false;
  released_pending_report boolean := false;
  editable boolean := false;
  own_report boolean := false;
  has_report boolean := false;
  ack timestamptz;
  reason text := 'Sign in with your responder account.';
BEGIN
  IF actor IS NULL OR coalesce(auth.role(), '') <> 'authenticated' OR NOT EXISTS (
    SELECT 1 FROM profiles p WHERE p.id = actor AND p.role = 'Field Officer' AND NOT coalesce(p.account_disabled, false)
  ) THEN
    RETURN jsonb_build_object(
      'is_lead', false, 'is_incident_lead', false, 'can_submit', false, 'can_save_draft', false,
      'can_update_progress', false, 'can_edit_report', false, 'can_upload_media', false,
      'can_acknowledge', false, 'can_request_backup', false, 'can_view_report', false,
      'lead_officer_id', NULL, 'station_assignment_id', NULL, 'reason', reason
    );
  END IF;

  SELECT * INTO i FROM incidents WHERE id = p_incident_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'is_lead', false, 'is_incident_lead', false, 'can_submit', false, 'can_save_draft', false,
      'can_update_progress', false, 'can_edit_report', false, 'can_upload_media', false,
      'can_acknowledge', false, 'can_request_backup', false, 'can_view_report', false,
      'lead_officer_id', NULL, 'station_assignment_id', NULL, 'reason', 'This incident is not available.'
    );
  END IF;

  -- Prefer active non-released assignment, then lead + responsible station, then newest id.
  SELECT * INTO a FROM incident_station_assignments x
    WHERE x.incident_id = p_incident_id AND actor = ANY(x.assigned_officer_ids)
      AND x.status IN ('accepted', 'assigned', 'in_progress', 'completed', 'released')
      AND EXISTS (SELECT 1 FROM profiles p WHERE p.id = actor AND p.station_id = x.station_id AND p.agency_id = x.agency_id)
    ORDER BY
      CASE WHEN x.operational_released_at IS NULL AND x.status IN ('accepted', 'assigned', 'in_progress') THEN 0 ELSE 1 END,
      CASE WHEN x.role = 'lead' AND x.station_id = i.assigned_station_id THEN 0 ELSE 1 END,
      x.id DESC
    LIMIT 1;

  member := FOUND;
  lead := coalesce(member AND a.lead_officer_id = actor, false);
  primary_lead := coalesce(lead AND a.role = 'lead' AND a.station_id = i.assigned_station_id AND i.assigned_officer_id = actor, false);
  active_member := coalesce(
    member AND i.status NOT IN ('closed', 'rejected', 'cancelled', 'resolved')
      AND a.status IN ('accepted', 'assigned', 'in_progress', 'completed')
      AND a.operational_released_at IS NULL,
    false
  );

  SELECT EXISTS(SELECT 1 FROM unit_reports WHERE incident_id = p_incident_id AND responder_id = actor) INTO own_report;
  SELECT EXISTS(SELECT 1 FROM unit_reports WHERE station_assignment_id = a.id) INTO has_report;

  -- Allow an early-released primary lead to finish documentation before closure so publication never deadlocks.
  released_pending_report := coalesce(
    primary_lead AND a.status = 'released' AND NOT has_report
      AND NOT (actor = ANY(coalesce(a.completed_officer_ids, '{}'::uuid[])))
      AND i.status NOT IN ('closed', 'rejected', 'cancelled'),
    false
  );

  editable := (active_member OR released_pending_report) AND lead AND NOT has_report
    AND NOT (actor = ANY(coalesce(a.completed_officer_ids, '{}'::uuid[])));

  IF member THEN
    SELECT created_at INTO ack
    FROM incident_assignment_history
    WHERE station_assignment_id = a.id AND actor_id = actor AND action = 'responder_assignment_acknowledged'
    ORDER BY created_at LIMIT 1;
  END IF;

  IF NOT member THEN
    reason := 'This incident is not assigned to your current team.';
  ELSIF NOT active_member AND NOT released_pending_report THEN
    reason := 'This incident is available for viewing only.';
  ELSIF NOT lead THEN
    reason := 'Your station team lead records arrival and submits the team report. You can view updates and use team chat.';
  ELSIF has_report THEN
    reason := 'Your station team report has already been submitted.';
  ELSIF NOT (actor = ANY(coalesce(a.arrived_officer_ids, '{}'::uuid[]))) AND NOT released_pending_report THEN
    reason := 'Mark your team as arrived before submitting.';
  ELSE
    reason := 'You can submit your station team report.';
  END IF;

  RETURN jsonb_build_object(
    'is_lead', lead,
    'is_incident_lead', primary_lead,
    'can_submit', editable AND (actor = ANY(coalesce(a.arrived_officer_ids, '{}'::uuid[])) OR released_pending_report),
    'can_save_draft', editable,
    'can_update_progress', active_member AND lead AND NOT has_report,
    'can_edit_report', editable,
    'can_upload_media', editable,
    'can_acknowledge', active_member,
    'acknowledged_at', ack,
    'can_request_backup', active_member AND primary_lead,
    'can_view_report', own_report,
    'lead_officer_id', CASE WHEN member THEN a.lead_officer_id END,
    'station_assignment_id', CASE WHEN member THEN a.id END,
    'reason', reason
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_field_report_permission(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_field_report_permission(uuid) TO authenticated;

-- Mark multi-officer lead teams as completed as soon as the primary lead submits.
DO $migration$
DECLARE
  v_def text;
  v_old text := 'v_done := COALESCE(v_assignment.assigned_officer_ids, ''{}''::uuid[]) <@ v_completed;';
  v_new text := 'v_done := (v_assignment.role = ''lead'') OR (COALESCE(v_assignment.assigned_officer_ids, ''{}''::uuid[]) <@ v_completed);';
BEGIN
  SELECT replace(pg_get_functiondef(oid), chr(13), '') INTO STRICT v_def
  FROM pg_proc WHERE oid = 'public.submit_responder_contribution(uuid,text,text,jsonb)'::regprocedure;
  IF strpos(v_def, v_new) = 0 AND strpos(v_def, v_old) > 0 THEN
    v_def := replace(v_def, v_old, v_new);
    EXECUTE v_def;
  END IF;
END $migration$;

-- =============================================================================
-- 5. Final documentation trigger (BFP non-fire & MDRRMO on-site treatment),
--    PDRRMO lead report agency normalization, and field-reports storage policy
-- =============================================================================
CREATE OR REPLACE FUNCTION public.require_complete_final_documentation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  details jsonb := NEW.draft_details;
  template text;
  missing text[] := '{}';
  v_bfp_op text;
  v_facility_type text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status = NEW.status AND OLD.draft_details IS NOT DISTINCT FROM details
       AND OLD.agency_type IS NOT DISTINCT FROM NEW.agency_type THEN
      RETURN NEW;
    END IF;
  END IF;

  SELECT report_template INTO template FROM agencies WHERE lower(short_name) = lower(NEW.agency_type);
  template := coalesce(template, CASE lower(NEW.agency_type)
    WHEN 'pnp' THEN 'pnp' WHEN 'bfp' THEN 'bfp' WHEN 'mdrrmo' THEN 'mdrrmo'
    WHEN 'pdrrmo' THEN 'mdrrmo' WHEN 'mdrrmo_disaster' THEN 'mdrrmo' ELSE 'general' END);

  IF jsonb_typeof(details) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Enter report details before review' USING ERRCODE = '22023';
  END IF;

  IF template = 'pnp' THEN
    IF jsonb_typeof(coalesce(details->'caseNumber', details->'case_number')) IS DISTINCT FROM 'string'
      OR length(btrim(coalesce(details->>'caseNumber', details->>'case_number', ''))) NOT BETWEEN 1 AND 80
      OR coalesce(details->>'caseNumber', details->>'case_number', '') !~ '[^[:space:]]' THEN
      missing := array_append(missing, 'Case number');
    END IF;
    IF jsonb_typeof(details->'incident_type') IS DISTINCT FROM 'string'
      OR length(coalesce(details->>'incident_type', '')) > 600
      OR EXISTS (
        SELECT 1 FROM unnest(string_to_array(coalesce(details->>'incident_type', ''), ',')) AS x(value)
        WHERE value !~ '[^[:space:]]' OR length(btrim(value)) > 120
      )
      OR coalesce(details->>'incident_type', '') !~ '[^[:space:]]' THEN
      missing := array_append(missing, 'Final incident types');
    END IF;
  END IF;

  IF template IN ('general', 'pnp') THEN
    IF coalesce(details->>'narrative', '') !~ '[^[:space:]]' OR
       length(regexp_replace(coalesce(details->>'narrative', ''), '^[[:space:]]+|[[:space:]]+$', '', 'g')) < 20 THEN
      missing := array_append(missing, 'Incident narrative (at least 20 characters)');
    END IF;
    IF template = 'general' THEN
      IF coalesce(details->>'actionsTaken', details->>'actions_taken', '') !~ '[^[:space:]]' THEN
        missing := array_append(missing, 'Actions taken');
      END IF;
      IF coalesce(details->>'outcome', '') !~ '[^[:space:]]' THEN
        missing := array_append(missing, 'Outcome / follow-up');
      END IF;
    END IF;
  ELSIF template = 'bfp' THEN
    v_bfp_op := lower(btrim(coalesce(details->'bfp_statistics'->>'operation', 'fire')));
    IF coalesce(details->>'fireLocation', details->>'fire_location', '') !~ '[^[:space:]]' THEN
      missing := array_append(missing, 'Fire location');
    END IF;
    IF v_bfp_op NOT IN ('technical rescue', 'other emergency') THEN
      IF coalesce(details->>'classOfFire', details->>'class_of_fire', '') !~ '[^[:space:]]' THEN
        missing := array_append(missing, 'Class of fire');
      END IF;
      IF coalesce(details->>'alarmType', details->>'alarm_type', '') !~ '[^[:space:]]' THEN
        missing := array_append(missing, 'Type of alarm');
      END IF;
    END IF;
    IF coalesce(details->>'narrative', '') !~ '[^[:space:]]' THEN
      missing := array_append(missing, 'Incident narrative');
    END IF;
  ELSIF template = 'mdrrmo' THEN
    IF coalesce(details->>'narrative', '') !~ '[^[:space:]]' THEN
      missing := array_append(missing, 'Narrative report');
    END IF;
    IF upper(coalesce(details->>'report_type', '')) = 'DISASTER' OR lower(NEW.agency_type) = 'mdrrmo_disaster' THEN
      IF coalesce(details->>'disaster_type', '') !~ '[^[:space:]]' THEN
        missing := array_append(missing, 'Disaster type');
      END IF;
      IF coalesce(details->>'affected_area', '') !~ '[^[:space:]]' THEN
        missing := array_append(missing, 'Affected area');
      END IF;
    ELSE
      IF coalesce(details->>'incidentLocation', details->>'incident_location', '') !~ '[^[:space:]]' THEN
        missing := array_append(missing, 'Incident location');
      END IF;
      IF coalesce(details->>'natureOfCall', details->>'nature_of_call', '') !~ '[^[:space:]]' THEN
        missing := array_append(missing, 'Nature of call');
      END IF;
      IF coalesce(details->>'emergencyType', details->>'emergency_type', '') !~ '[^[:space:]]' THEN
        missing := array_append(missing, 'Incident / response type');
      END IF;
      v_facility_type := lower(btrim(coalesce(details->>'facilityType', details->>'facility_type', '')));
      IF coalesce(details->>'facilityName', details->>'facility_name', '') ~ '[^[:space:]]'
         OR coalesce(details->>'time_facility', '') ~ '[^[:space:]]'
         OR coalesce(details->>'time_handover', '') ~ '[^[:space:]]'
         OR v_facility_type NOT IN ('', 'none', 'on-site treatment') THEN
        IF v_facility_type IN ('', 'none', 'on-site treatment') THEN
          missing := array_append(missing, 'Receiving facility type');
        END IF;
        IF coalesce(details->>'facilityName', details->>'facility_name', '') !~ '[^[:space:]]' THEN
          missing := array_append(missing, 'Receiving facility name');
        END IF;
      END IF;
    END IF;
  END IF;

  IF cardinality(missing) > 0 THEN
    RAISE EXCEPTION 'Complete the required report fields: %', array_to_string(missing, ', ') USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_lead_unit_report()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  assignment_id bigint;
  perm jsonb;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'report_immutable: Submitted field reports cannot be changed or deleted' USING ERRCODE = '42501';
  END IF;
  assignment_id := workflow_require_lead_field_report(NEW.incident_id);
  IF NEW.responder_id IS DISTINCT FROM auth.uid() OR NEW.station_assignment_id IS DISTINCT FROM assignment_id THEN
    RAISE EXCEPTION 'report_actor_mismatch: Use the authenticated lead and current station assignment' USING ERRCODE = '42501';
  END IF;
  perm := get_my_field_report_permission(NEW.incident_id);
  IF NOT coalesce((perm->>'can_submit')::boolean, false) THEN
    RAISE EXCEPTION 'lead_report_unavailable: %', perm->>'reason' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM incident_station_assignments a
    JOIN agencies g ON g.id = a.agency_id
    WHERE a.id = assignment_id
      AND (CASE lower(btrim(g.short_name)) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(btrim(g.short_name)) END) =
          (CASE lower(btrim(NEW.agency)) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(btrim(NEW.agency)) END)
  ) THEN
    RAISE EXCEPTION 'report_agency_mismatch: Use your current response team agency' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

-- Permissive storage INSERT policy for field-reports folder (coexists with restrictive lead policy)
DROP POLICY IF EXISTS "Responders upload field report media" ON storage.objects;
CREATE POLICY "Responders upload field report media"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'incident-media'
  AND (storage.foldername(name))[1] = 'field-reports'
);

-- =============================================================================
-- 6. Reopen incident: keep already-completed teams operationally released
-- =============================================================================
DO $migration$
DECLARE
  v_def text;
BEGIN
  SELECT replace(pg_get_functiondef(oid), chr(13), '') INTO STRICT v_def
  FROM pg_proc WHERE oid = 'public.reopen_incident(uuid,uuid,text)'::regprocedure;

  IF strpos(v_def, 'v_incident.assigned_officer_id = ANY(v_existing_report_officers)') = 0 THEN
    v_def := replace(
      v_def,
      'v_team_is_done := (v_restored_officer_ids <@ v_existing_report_officers);',
      'v_team_is_done := (v_incident.assigned_officer_id = ANY(v_existing_report_officers)) OR (v_restored_officer_ids <@ v_existing_report_officers);'
    );
  END IF;

  v_def := replace(
    v_def,
    'operational_released_at = CASE WHEN v_reopen_status=''pending'' THEN coalesce(operational_released_at,v_now) ELSE NULL END,',
    'operational_released_at = CASE WHEN v_reopen_status=''pending'' OR v_team_is_done THEN coalesce(operational_released_at,v_now) ELSE NULL END,'
  );
  v_def := replace(
    v_def,
    'operational_released_by = CASE WHEN v_reopen_status=''pending'' THEN p_actor_id ELSE NULL END,',
    'operational_released_by = CASE WHEN v_reopen_status=''pending'' OR v_team_is_done THEN coalesce(operational_released_by,p_actor_id) ELSE NULL END,'
  );

  EXECUTE v_def;
END $migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
