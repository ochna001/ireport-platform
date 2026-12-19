BEGIN;

CREATE FUNCTION public.require_complete_final_documentation()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
DECLARE
  details jsonb := NEW.draft_details;
  template text;
  missing text[] := '{}';
BEGIN
  IF TG_OP='UPDATE' THEN
    IF OLD.status=NEW.status AND OLD.draft_details IS NOT DISTINCT FROM details
       AND OLD.agency_type IS NOT DISTINCT FROM NEW.agency_type THEN
      RETURN NEW;
    END IF;
  END IF;

  SELECT report_template INTO template FROM agencies WHERE lower(short_name)=lower(NEW.agency_type);
  template := coalesce(template, CASE lower(NEW.agency_type)
    WHEN 'pnp' THEN 'pnp' WHEN 'bfp' THEN 'bfp' WHEN 'mdrrmo' THEN 'mdrrmo'
    WHEN 'pdrrmo' THEN 'mdrrmo' WHEN 'mdrrmo_disaster' THEN 'mdrrmo' ELSE 'general' END);

  IF jsonb_typeof(details) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Enter report details before review' USING ERRCODE='22023';
  END IF;
  IF template='pnp' THEN
    IF jsonb_typeof(coalesce(details->'caseNumber', details->'case_number')) IS DISTINCT FROM 'string'
      OR length(btrim(coalesce(details->>'caseNumber', details->>'case_number',''))) NOT BETWEEN 1 AND 80
      OR coalesce(details->>'caseNumber', details->>'case_number','') !~ '[^[:space:]]' THEN
      missing := array_append(missing,'Case number');
    END IF;
    IF jsonb_typeof(details->'incident_type') IS DISTINCT FROM 'string'
      OR length(coalesce(details->>'incident_type','')) > 600
      OR EXISTS(SELECT 1 FROM unnest(string_to_array(coalesce(details->>'incident_type',''),',')) AS x(value)
                WHERE value !~ '[^[:space:]]' OR length(btrim(value)) > 120)
      OR coalesce(details->>'incident_type','') !~ '[^[:space:]]' THEN
      missing := array_append(missing,'Final incident types');
    END IF;
  END IF;

  IF template IN ('general','pnp') THEN
    IF coalesce(details->>'narrative','') !~ '[^[:space:]]' OR
       length(regexp_replace(coalesce(details->>'narrative',''),'^[[:space:]]+|[[:space:]]+$','','g'))<20 THEN
      missing := array_append(missing,'Incident narrative (at least 20 characters)');
    END IF;
    IF template='general' THEN
      IF coalesce(details->>'actionsTaken',details->>'actions_taken','') !~ '[^[:space:]]' THEN
        missing := array_append(missing,'Actions taken');
      END IF;
      IF coalesce(details->>'outcome','') !~ '[^[:space:]]' THEN
        missing := array_append(missing,'Outcome / follow-up');
      END IF;
    END IF;
  ELSIF template='bfp' THEN
    IF coalesce(details->>'fireLocation',details->>'fire_location','') !~ '[^[:space:]]' THEN missing := array_append(missing,'Fire location'); END IF;
    IF coalesce(details->>'classOfFire',details->>'class_of_fire','') !~ '[^[:space:]]' THEN missing := array_append(missing,'Class of fire'); END IF;
    IF coalesce(details->>'alarmType',details->>'alarm_type','') !~ '[^[:space:]]' THEN missing := array_append(missing,'Type of alarm'); END IF;
    IF coalesce(details->>'narrative','') !~ '[^[:space:]]' THEN missing := array_append(missing,'Incident narrative'); END IF;
  ELSIF template='mdrrmo' THEN
    IF coalesce(details->>'narrative','') !~ '[^[:space:]]' THEN missing := array_append(missing,'Narrative report'); END IF;
    IF upper(coalesce(details->>'report_type',''))='DISASTER' OR lower(NEW.agency_type)='mdrrmo_disaster' THEN
      IF coalesce(details->>'disaster_type','') !~ '[^[:space:]]' THEN missing := array_append(missing,'Disaster type'); END IF;
      IF coalesce(details->>'affected_area','') !~ '[^[:space:]]' THEN missing := array_append(missing,'Affected area'); END IF;
    ELSE
      IF coalesce(details->>'incidentLocation',details->>'incident_location','') !~ '[^[:space:]]' THEN missing := array_append(missing,'Incident location'); END IF;
      IF coalesce(details->>'natureOfCall',details->>'nature_of_call','') !~ '[^[:space:]]' THEN missing := array_append(missing,'Nature of call'); END IF;
      IF coalesce(details->>'emergencyType',details->>'emergency_type','') !~ '[^[:space:]]' THEN missing := array_append(missing,'Incident / response type'); END IF;
      IF coalesce(details->>'facilityName',details->>'facility_name','') ~ '[^[:space:]]'
         OR coalesce(details->>'time_facility','') ~ '[^[:space:]]' OR coalesce(details->>'time_handover','') ~ '[^[:space:]]'
         OR lower(coalesce(details->>'facilityType',details->>'facility_type','')) NOT IN ('','none') THEN
        IF lower(coalesce(details->>'facilityType',details->>'facility_type','')) IN ('','none') THEN
          missing := array_append(missing,'Receiving facility type');
        END IF;
        IF coalesce(details->>'facilityName',details->>'facility_name','') !~ '[^[:space:]]' THEN
          missing := array_append(missing,'Receiving facility name');
        END IF;
      END IF;
    END IF;
  END IF;

  IF cardinality(missing)>0 THEN
    RAISE EXCEPTION 'Complete the required report fields: %', array_to_string(missing,', ') USING ERRCODE='22023';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.require_complete_final_documentation() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER require_complete_final_documentation BEFORE INSERT OR UPDATE ON public.final_report_drafts
 FOR EACH ROW WHEN (NEW.status IN ('ready_for_review','published'))
 EXECUTE FUNCTION public.require_complete_final_documentation();

COMMIT;
