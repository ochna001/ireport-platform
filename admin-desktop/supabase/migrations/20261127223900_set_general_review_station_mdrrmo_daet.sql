-- Designate MDRRMO Daet as the official general-review / unclear-incident intake desk
-- so P3 routine-review and unclear/needs-details reports route directly to MDRRMO Daet
-- instead of falling back to main_dispatcher with owner_station_id = NULL.

UPDATE public.dispatch_review_settings
SET general_station_id = (
  SELECT s.id
  FROM public.agency_stations s
  JOIN public.agencies a ON a.id = s.agency_id
  WHERE lower(a.short_name) IN ('mdrrmo', 'pdrrmo')
    AND s.intake_enabled = true
  ORDER BY (s.name ILIKE '%Daet%') DESC, s.id ASC
  LIMIT 1
)
WHERE id = true;
