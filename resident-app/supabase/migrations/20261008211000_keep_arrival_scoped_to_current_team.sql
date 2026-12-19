BEGIN;
CREATE OR REPLACE FUNCTION public.workflow_scope_officer_arrival()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF OLD.operational_released_at IS NOT NULL AND NEW.status IN ('accepted','assigned','in_progress') THEN
  NEW.arrived_officer_ids:='{}';
 ELSE
  NEW.arrived_officer_ids:=ARRAY(SELECT DISTINCT officer_id FROM unnest(NEW.arrived_officer_ids) officer_id WHERE officer_id=ANY(NEW.assigned_officer_ids));
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER scope_officer_arrival BEFORE UPDATE ON public.incident_station_assignments
 FOR EACH ROW EXECUTE FUNCTION public.workflow_scope_officer_arrival();
COMMIT;
