BEGIN;
CREATE OR REPLACE FUNCTION public.workflow_project_notification(p_notification public.notifications,p_historical boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_title text:=p_notification.title; v_body text:=coalesce(p_notification.body,'');
 v_key text; v_station integer; v_title_lower text:=lower(p_notification.title);
BEGIN
  IF v_title_lower LIKE '%test%notification%' OR v_title_lower LIKE '%test%auth%'
     OR v_title_lower='new incident assignment' THEN RETURN; END IF;
  IF NOT p_historical AND v_title_lower='supporting assignment dispatched' THEN RETURN; END IF;
  -- Future status changes have a canonical history event, not a recipient delivery.
  IF NOT p_historical AND (v_title_lower IN ('report assigned','response in progress','responders at the scene',
    'incident resolved','report closed','report cancelled','report needs attention','incident status updated','incident update')
    OR lower(v_body) LIKE 'your incident%') THEN RETURN; END IF;
  IF v_title_lower='report assigned' THEN v_body:='An agency was assigned to the incident.';
  ELSIF v_title_lower='response in progress' THEN v_body:='Incident response was marked in progress.';
  ELSIF v_title_lower='responders at the scene' THEN v_body:='Responders recorded arrival at the incident.';
  ELSIF v_title_lower='incident resolved' THEN v_body:='The incident response was marked resolved.';
  ELSIF v_title_lower='report closed' THEN v_body:='The incident record was closed.';
  ELSIF v_title_lower='report cancelled' THEN v_body:='The incident was cancelled.';
  ELSIF v_title_lower='report needs attention' THEN v_title:='Report rejected'; v_body:='The report was rejected. Review the incident record for the reason.';
  ELSE
    v_body:=regexp_replace(v_body,'your reported incident|your incident report|your incident|your report','the incident','gi');
  END IF;
  v_key:=CASE WHEN NOT p_historical AND p_notification.event_key IS NOT NULL
    THEN 'delivery:'||CASE WHEN p_notification.recipient_id IS NULL THEN p_notification.event_key ELSE regexp_replace(p_notification.event_key,':'||p_notification.recipient_id::text||'$', '') END
    ELSE (CASE WHEN p_historical THEN 'legacy:' ELSE 'delivery:' END)||md5(coalesce(p_notification.incident_id::text,'')||'|'||v_title||'|'||v_body||'|'||
      (CASE WHEN p_historical THEN floor(extract(epoch FROM p_notification.created_at)/60) ELSE extract(epoch FROM p_notification.created_at) END)::text) END;
  SELECT station_id INTO v_station FROM profiles WHERE id=p_notification.recipient_id;
  INSERT INTO admin_notification_events(event_key,incident_id,title,body,created_at,station_ids,recipient_ids,initial_read,source_kind)
  VALUES(v_key,p_notification.incident_id,v_title,v_body,p_notification.created_at,
    CASE WHEN v_station IS NULL THEN '{}'::integer[] ELSE ARRAY[v_station] END,
    CASE WHEN p_notification.recipient_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[p_notification.recipient_id] END,
    p_historical AND coalesce(p_notification.is_read,false),'notification')
  ON CONFLICT(event_key) DO UPDATE SET
    station_ids=ARRAY(SELECT DISTINCT x FROM unnest(admin_notification_events.station_ids||excluded.station_ids) x),
    recipient_ids=ARRAY(SELECT DISTINCT x FROM unnest(admin_notification_events.recipient_ids||excluded.recipient_ids) x),
    initial_read=admin_notification_events.initial_read AND excluded.initial_read;
END $$;
CREATE OR REPLACE FUNCTION public.get_admin_notification_page(p_actor_id uuid,p_offset integer DEFAULT 0,p_limit integer DEFAULT 50,p_search text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_data jsonb; v_total bigint; v_unread bigint; BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 SELECT count(*) FILTER(WHERE NOT(e.initial_read OR r.event_id IS NOT NULL)) INTO v_unread
 FROM admin_notification_events e LEFT JOIN admin_notification_reads r ON r.event_id=e.id AND r.actor_id=p_actor_id
 WHERE workflow_admin_event_allowed(p_actor_id,e);
 SELECT count(*) INTO v_total FROM admin_notification_events e LEFT JOIN incidents i ON i.id=e.incident_id
 WHERE workflow_admin_event_allowed(p_actor_id,e) AND (coalesce(p_search,'')='' OR
   concat_ws(' ',e.title,e.body,i.incident_reference,i.location_address) ILIKE '%'||p_search||'%');
 SELECT coalesce(jsonb_agg(t.row ORDER BY t.created_at DESC,t.id DESC),'[]') INTO v_data FROM (
  SELECT e.id,e.created_at,jsonb_build_object('id',e.id,'event_key',e.event_key,'title',e.title,'body',e.body,
   'requires_attention',i.status NOT IN ('resolved','closed','cancelled','rejected') AND
    ((i.assigned_station_id IS NULL AND i.status IN ('pending','ai_routing')) OR EXISTS(SELECT 1 FROM backup_requests b WHERE b.incident_id=i.id AND b.status IN ('pending','acknowledged'))),
   'incident_id',e.incident_id,'is_read',e.initial_read OR r.event_id IS NOT NULL,'created_at',e.created_at,
   'incidents',CASE WHEN i.id IS NULL THEN NULL ELSE jsonb_build_object('id',i.id,'incident_reference',i.incident_reference,
    'agency_type',i.agency_type,'description',i.description,'status',i.status) END) AS row
  FROM admin_notification_events e LEFT JOIN admin_notification_reads r ON r.event_id=e.id AND r.actor_id=p_actor_id
  LEFT JOIN incidents i ON i.id=e.incident_id WHERE workflow_admin_event_allowed(p_actor_id,e)
   AND (coalesce(p_search,'')='' OR concat_ws(' ',e.title,e.body,i.incident_reference,i.location_address) ILIKE '%'||p_search||'%')
  ORDER BY e.created_at DESC,e.id DESC LIMIT least(greatest(p_limit,1),100) OFFSET greatest(p_offset,0)
 ) t;
 RETURN jsonb_build_object('data',v_data,'total',v_total,'unreadCount',coalesce(v_unread,0),
   'hasMore',greatest(p_offset,0)+jsonb_array_length(v_data)<v_total);
END $$;
COMMIT;
