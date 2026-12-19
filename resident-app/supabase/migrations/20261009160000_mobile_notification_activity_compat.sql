BEGIN;
-- Existing mobile tables and workflow signatures are retained.
CREATE FUNCTION public.mobile_can_access_incident(p_incident_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT auth.uid() IS NOT NULL AND EXISTS(SELECT 1 FROM incidents i WHERE i.id=p_incident_id AND
 (i.reporter_id=auth.uid() OR EXISTS(SELECT 1 FROM profiles p WHERE p.id=auth.uid() AND
 (p.email='pin-admin@system.ireport.local' OR p.role='Admin' OR
  (p.role IN ('Chief','Desk Officer') AND (workflow_actor_is_dispatcher(i.id,p.id) OR p.station_id=i.assigned_station_id OR EXISTS(
    SELECT 1 FROM backup_requests b WHERE b.incident_id=i.id AND b.status IN ('pending','acknowledged') AND workflow_actor_is_station_dispatcher(b.target_station_id,p.id)) OR EXISTS(
    SELECT 1 FROM incident_station_assignments a WHERE a.incident_id=i.id AND a.station_id=p.station_id))) OR
  (p.role='Field Officer' AND (p.id=i.assigned_officer_id OR p.id=ANY(i.assigned_officer_ids) OR EXISTS(
    SELECT 1 FROM incident_station_assignments a WHERE a.incident_id=i.id AND p.id=ANY(a.assigned_officer_ids)) OR EXISTS(
    SELECT 1 FROM unit_reports r WHERE r.incident_id=i.id AND r.responder_id=p.id)))))));
$$;
CREATE FUNCTION public.mobile_is_incident_staff(p_incident_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT mobile_can_access_incident(p_incident_id) AND EXISTS(SELECT 1 FROM profiles WHERE id=auth.uid() AND role IN ('Admin','Chief','Desk Officer','Field Officer'));
$$;
DROP POLICY IF EXISTS "Allow insert to incident_status_history" ON public.incident_status_history;
DROP POLICY IF EXISTS "Allow read incident_status_history" ON public.incident_status_history;
DROP POLICY IF EXISTS "Anyone can read status history" ON public.incident_status_history;
DROP POLICY IF EXISTS "Authenticated users can insert status history" ON public.incident_status_history;
CREATE POLICY mobile_history_read ON public.incident_status_history FOR SELECT TO authenticated
 USING(superseded_by IS NULL AND mobile_can_access_incident(incident_id));
-- Legacy authenticated dispatch clients may append the actual current status, with their own identity.
CREATE POLICY mobile_history_dispatch_insert ON public.incident_status_history FOR INSERT TO authenticated
 WITH CHECK(mobile_is_incident_staff(incident_id) AND EXISTS(SELECT 1 FROM profiles p WHERE p.id=auth.uid() AND p.role IN ('Admin','Chief','Desk Officer'))
 AND changed_by=auth.uid()::text AND actor_provenance='legacy_unverified'
 AND EXISTS(SELECT 1 FROM incidents i WHERE i.id=incident_id AND i.status=incident_status_history.status));
DROP POLICY IF EXISTS "Anyone can view incident updates" ON public.incident_updates;
DROP POLICY IF EXISTS "Officers can create incident updates" ON public.incident_updates;
CREATE POLICY mobile_updates_read ON public.incident_updates FOR SELECT TO authenticated
 USING(mobile_can_access_incident(incident_id) AND (visible_to_reporter OR mobile_is_incident_staff(incident_id)));
CREATE POLICY mobile_updates_staff_insert ON public.incident_updates FOR INSERT TO authenticated
 WITH CHECK(mobile_is_incident_staff(incident_id) AND author_id=auth.uid() AND source NOT IN ('system','agent_k'));
DROP POLICY IF EXISTS "System can insert notifications" ON public.notifications;
-- Older responder builds that create backup alerts directly remain supported, scoped to their assigned incident.
CREATE POLICY mobile_legacy_backup_notice ON public.notifications FOR INSERT TO authenticated
 WITH CHECK(mobile_is_incident_staff(incident_id) AND lower(title) LIKE '%backup%request%' AND EXISTS(
 SELECT 1 FROM profiles p WHERE p.id=recipient_id AND p.role IN ('Admin','Chief','Desk Officer')));
REVOKE EXECUTE ON FUNCTION public.workflow_record_status_history(uuid,text,text,uuid,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workflow_record_status_history(uuid,text,text,uuid,timestamptz) TO service_role;

CREATE FUNCTION public.mobile_notification_kind(p_title text,p_body text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path=public AS $$
DECLARE t text:=lower(coalesce(p_title,'')); b text:=lower(coalesce(p_body,'')); BEGIN
 IF t LIKE '%backup%' OR t LIKE '%request%' AND t NOT LIKE '%report needs attention%' THEN RETURN NULL; END IF;
 IF t ~ 'resolved' THEN RETURN 'resolved'; ELSIF t ~ 'closed' THEN RETURN 'closed';
 ELSIF t ~ 'cancelled|canceled' THEN RETURN 'cancelled'; ELSIF t ~ 'rejected|report needs attention' THEN RETURN 'rejected';
 ELSIF t ~ 'assigned|assignment' THEN RETURN 'assigned';
 ELSIF t ~ 'response in progress|responders.*scene|responders.*way' THEN RETURN 'in_progress'; END IF;
 IF t IN ('incident update','incident status updated','status update') THEN
  IF b ~ '\mai_routing\M|\mpending\M' THEN RETURN 'internal';
  ELSIF b ~ '\min_progress\M|\mresponding\M' THEN RETURN 'in_progress';
  ELSIF b ~ '\mresolved\M' THEN RETURN 'resolved'; ELSIF b ~ '\mclosed\M' THEN RETURN 'closed';
  ELSIF b ~ '\mcancelled\M' THEN RETURN 'cancelled'; ELSIF b ~ '\mrejected\M' THEN RETURN 'rejected';
  ELSIF b ~ '\massigned\M' THEN RETURN 'assigned'; END IF;
 END IF;
 RETURN NULL;
END $$;
CREATE FUNCTION public.mobile_notification_rows(p_user uuid)
RETURNS TABLE(id bigint,recipient_id uuid,incident_id uuid,title text,body text,is_read boolean,created_at timestamptz,event_key text,incidents jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 WITH base AS(SELECT n.*,mobile_notification_kind(n.title,n.body) kind FROM notifications n WHERE n.recipient_id=p_user),
 ranked AS(SELECT b.*,row_number() OVER w rn,bool_and(coalesce(b.is_read,false)) OVER w all_read FROM base b
 WHERE NOT coalesce((EXISTS(SELECT 1 FROM profiles p WHERE p.id=p_user AND p.role='Resident') AND (b.kind='internal' OR
  (lower(b.title)='incident update' AND lower(b.body) LIKE '%updated by the response team%' AND EXISTS(
   SELECT 1 FROM base x WHERE x.incident_id=b.incident_id AND x.kind='internal' AND abs(extract(epoch FROM x.created_at-b.created_at))<=120)))),false)
 WINDOW w AS(PARTITION BY b.incident_id,coalesce(b.kind,b.title||'|'||b.body),b.created_at
 ORDER BY CASE WHEN lower(b.title) IN ('incident update','incident status updated','status update') THEN 1 ELSE 0 END,b.id DESC
 ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING))
 SELECT n.id,n.recipient_id,n.incident_id,n.title,n.body,n.all_read,n.created_at,n.event_key,
 CASE WHEN i.id IS NULL THEN NULL ELSE jsonb_build_object('incident_reference',i.incident_reference,'reference_year',i.reference_year,'reference_number',i.reference_number,'status',i.status) END
 FROM ranked n LEFT JOIN incidents i ON i.id=n.incident_id WHERE n.rn=1;
$$;
CREATE FUNCTION public.get_my_notifications(p_before_at timestamptz DEFAULT NULL,p_before_id bigint DEFAULT NULL,p_limit integer DEFAULT 8)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE u uuid:=auth.uid(); v_data jsonb; v_total bigint; v_unread bigint; v_more boolean; v_at timestamptz; v_id bigint; BEGIN
 IF u IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
 SELECT count(*),count(*) FILTER(WHERE NOT is_read) INTO v_total,v_unread FROM mobile_notification_rows(u);
 SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.created_at DESC,x.id DESC),'[]') INTO v_data FROM (
 SELECT * FROM mobile_notification_rows(u) WHERE p_before_at IS NULL OR (created_at,id)<(p_before_at,coalesce(p_before_id,9223372036854775807))
 ORDER BY created_at DESC,id DESC LIMIT least(greatest(p_limit,1),100)) x;
 IF jsonb_array_length(v_data)>0 THEN v_at:=(v_data->-1->>'created_at')::timestamptz; v_id:=(v_data->-1->>'id')::bigint; END IF;
 SELECT EXISTS(SELECT 1 FROM mobile_notification_rows(u) WHERE (created_at,id)<(v_at,v_id)) INTO v_more;
 RETURN jsonb_build_object('data',v_data,'total',v_total,'unreadCount',v_unread,'hasMore',v_more,'nextBeforeAt',v_at,'nextBeforeId',v_id);
END $$;
CREATE FUNCTION public.mark_my_notifications_read(p_notification_id bigint DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE u uuid:=auth.uid(); n notifications; BEGIN
 IF u IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
 IF p_notification_id IS NULL THEN UPDATE notifications SET is_read=true WHERE recipient_id=u AND NOT coalesce(is_read,false); RETURN; END IF;
 SELECT * INTO n FROM notifications WHERE id=p_notification_id AND recipient_id=u;
 IF NOT FOUND THEN RAISE EXCEPTION 'Notification is not available to this account' USING ERRCODE='42501'; END IF;
 UPDATE notifications x SET is_read=true WHERE x.recipient_id=u AND x.incident_id IS NOT DISTINCT FROM n.incident_id AND x.created_at=n.created_at
 AND coalesce(mobile_notification_kind(x.title,x.body),x.title||'|'||x.body)=coalesce(mobile_notification_kind(n.title,n.body),n.title||'|'||n.body);
END $$;
CREATE FUNCTION public.mobile_sync_notification_read() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF pg_trigger_depth()>1 OR OLD.is_read IS NOT DISTINCT FROM NEW.is_read THEN RETURN NEW; END IF;
 UPDATE notifications n SET is_read=NEW.is_read WHERE n.id<>NEW.id AND n.recipient_id=NEW.recipient_id
 AND n.incident_id IS NOT DISTINCT FROM NEW.incident_id AND n.created_at=NEW.created_at AND n.is_read IS DISTINCT FROM NEW.is_read
 AND coalesce(mobile_notification_kind(n.title,n.body),n.title||'|'||n.body)=coalesce(mobile_notification_kind(NEW.title,NEW.body),NEW.title||'|'||NEW.body);
 RETURN NEW; END $$;
CREATE TRIGGER mobile_read_compatibility AFTER UPDATE OF is_read ON public.notifications FOR EACH ROW EXECUTE FUNCTION mobile_sync_notification_read();
CREATE FUNCTION public.get_my_incident_activity(p_incident_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_history jsonb; v_updates jsonb; BEGIN
 IF NOT mobile_can_access_incident(p_incident_id) THEN RAISE EXCEPTION 'Incident is not available to this account' USING ERRCODE='42501'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',h.id,'status',h.status,'notes',h.notes,'changed_at',h.changed_at,'changed_by',h.changed_by,
 'actor_label',CASE WHEN h.changed_by=auth.uid()::text THEN 'You' WHEN p.role='Field Officer' THEN 'Responder'
 WHEN p.role IN ('Admin','Chief','Desk Officer') THEN 'Dispatch' ELSE 'Actor not recorded' END) ORDER BY h.changed_at,h.id),'[]')
 INTO v_history FROM incident_status_history h LEFT JOIN profiles p ON p.id::text=h.changed_by WHERE h.incident_id=p_incident_id AND h.superseded_by IS NULL;
 SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.created_at,x.id),'[]') INTO v_updates FROM(
 SELECT id,update_text,update_type,source,created_at FROM incident_updates v WHERE v.incident_id=p_incident_id
 AND (v.visible_to_reporter OR mobile_is_incident_staff(p_incident_id))
 AND NOT(v.source='system' AND v.update_type='status' AND EXISTS(SELECT 1 FROM incident_status_history h WHERE h.incident_id=v.incident_id AND h.superseded_by IS NULL AND abs(extract(epoch FROM h.changed_at-v.created_at))<=2)))x;
 RETURN jsonb_build_object('history',v_history,'updates',v_updates);
END $$;
REVOKE ALL ON FUNCTION public.mobile_notification_rows(uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.get_my_notifications(timestamptz,bigint,integer),public.mark_my_notifications_read(bigint),public.get_my_incident_activity(uuid),public.mobile_can_access_incident(uuid),public.mobile_is_incident_staff(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_notifications(timestamptz,bigint,integer),public.mark_my_notifications_read(bigint),public.get_my_incident_activity(uuid),public.mobile_can_access_incident(uuid),public.mobile_is_incident_staff(uuid) TO authenticated,service_role;
COMMIT;
