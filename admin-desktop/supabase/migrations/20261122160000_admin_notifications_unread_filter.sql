BEGIN;

DROP FUNCTION IF EXISTS public.get_admin_notification_page(uuid, integer, integer, text);

CREATE OR REPLACE FUNCTION public.get_admin_notification_page(
  p_actor_id uuid,
  p_offset integer DEFAULT 0,
  p_limit integer DEFAULT 50,
  p_search text DEFAULT NULL::text,
  p_unread_only boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_data jsonb;
  v_total bigint;
  v_unread bigint;
BEGIN
  PERFORM workflow_require_actor_identity(p_actor_id);

  SELECT count(*) FILTER (WHERE NOT (e.initial_read OR r.event_id IS NOT NULL))
  INTO v_unread
  FROM admin_notification_events e
  LEFT JOIN admin_notification_reads r ON r.event_id = e.id AND r.actor_id = p_actor_id
  WHERE workflow_admin_event_allowed(p_actor_id, e);

  SELECT count(*)
  INTO v_total
  FROM admin_notification_events e
  LEFT JOIN admin_notification_reads r ON r.event_id = e.id AND r.actor_id = p_actor_id
  LEFT JOIN incidents i ON i.id = e.incident_id
  WHERE workflow_admin_event_allowed(p_actor_id, e)
    AND (NOT coalesce(p_unread_only, false) OR NOT (e.initial_read OR r.event_id IS NOT NULL))
    AND (coalesce(p_search, '') = '' OR concat_ws(' ', e.title, e.body, i.incident_reference, i.location_address) ILIKE '%' || p_search || '%');

  SELECT coalesce(jsonb_agg(t.row ORDER BY t.created_at DESC, t.id DESC), '[]')
  INTO v_data
  FROM (
    SELECT e.id, e.created_at, jsonb_build_object(
      'id', e.id,
      'event_key', e.event_key,
      'title', e.title,
      'body', e.body,
      'requires_attention', i.status NOT IN ('resolved', 'closed', 'cancelled', 'rejected') AND (
        (i.status IN ('pending', 'received', 'ai_routing', 'assigned') AND i.assigned_officer_id IS NULL AND cardinality(coalesce(i.assigned_officer_ids, '{}')) = 0)
        OR EXISTS (SELECT 1 FROM backup_requests b WHERE b.incident_id = i.id AND b.status IN ('pending', 'acknowledged'))
      ),
      'incident_id', e.incident_id,
      'is_read', e.initial_read OR r.event_id IS NOT NULL,
      'created_at', e.created_at,
      'incidents', CASE WHEN i.id IS NULL THEN NULL ELSE jsonb_build_object(
        'id', i.id,
        'incident_reference', i.incident_reference,
        'agency_type', i.agency_type,
        'description', i.description,
        'status', i.status,
        'assigned_station_id', i.assigned_station_id,
        'assigned_officer_id', i.assigned_officer_id,
        'assigned_officer_ids', i.assigned_officer_ids
      ) END
    ) AS row
    FROM admin_notification_events e
    LEFT JOIN admin_notification_reads r ON r.event_id = e.id AND r.actor_id = p_actor_id
    LEFT JOIN incidents i ON i.id = e.incident_id
    WHERE workflow_admin_event_allowed(p_actor_id, e)
      AND (NOT coalesce(p_unread_only, false) OR NOT (e.initial_read OR r.event_id IS NOT NULL))
      AND (coalesce(p_search, '') = '' OR concat_ws(' ', e.title, e.body, i.incident_reference, i.location_address) ILIKE '%' || p_search || '%')
    ORDER BY e.created_at DESC, e.id DESC
    LIMIT least(greatest(p_limit, 1), 100) OFFSET greatest(p_offset, 0)
  ) t;

  RETURN jsonb_build_object(
    'data', v_data,
    'total', v_total,
    'unreadCount', coalesce(v_unread, 0),
    'hasMore', greatest(p_offset, 0) + jsonb_array_length(v_data) < v_total
  );
END
$function$;

REVOKE ALL ON FUNCTION public.get_admin_notification_page(uuid, integer, integer, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_admin_notification_page(uuid, integer, integer, text, boolean) TO anon, authenticated, service_role;
NOTIFY pgrst, 'reload schema';

COMMIT;
