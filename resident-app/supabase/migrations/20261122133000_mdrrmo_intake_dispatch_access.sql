BEGIN;

CREATE OR REPLACE FUNCTION public.list_mdrrmo_default_intake(p_station_ids integer[])
RETURNS TABLE(incident_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH caller AS (
    SELECT p.id, p.station_id
    FROM public.profiles p
    WHERE p.id = auth.uid() AND NOT p.account_disabled
  )
  SELECT i.id
  FROM public.incidents i
  WHERE i.assigned_station_id IS NULL AND i.status IN ('pending', 'received', 'ai_routing')
    AND EXISTS (
      SELECT 1
      FROM public.agency_stations s
      JOIN public.agencies a ON a.id = s.agency_id
      WHERE s.id = ANY(p_station_ids) AND s.intake_enabled AND lower(a.short_name) IN ('mdrrmo', 'pdrrmo')
        AND (
          auth.role() = 'service_role'
          OR EXISTS (
            SELECT 1 FROM caller c
            WHERE public.intake_actor_is_main(c.id)
               OR (c.station_id = s.id AND public.is_default_mdrrmo_desk(c.id))
          )
        )
    )
  ORDER BY i.id;
$$;

REVOKE ALL ON FUNCTION public.list_mdrrmo_default_intake(integer[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_mdrrmo_default_intake(integer[]) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
