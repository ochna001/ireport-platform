BEGIN;
ALTER TABLE public.profiles
 ADD COLUMN account_disabled boolean NOT NULL DEFAULT false,
 ADD COLUMN disabled_at timestamptz,
 ADD COLUMN disabled_reason text,
 ADD COLUMN login_username text CHECK(login_username IS NULL OR login_username ~ '^[a-z][a-z0-9_]{2,31}$');
CREATE UNIQUE INDEX profiles_login_username_unique ON public.profiles(lower(login_username)) WHERE login_username IS NOT NULL;

CREATE FUNCTION public.guard_profile_account_access() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE access_changed boolean;
BEGIN
 access_changed:=NEW.account_disabled OR NEW.login_username IS NOT NULL;
 IF TG_OP='UPDATE' THEN
  access_changed:=NEW.account_disabled IS DISTINCT FROM OLD.account_disabled
   OR NEW.disabled_at IS DISTINCT FROM OLD.disabled_at OR NEW.disabled_reason IS DISTINCT FROM OLD.disabled_reason
   OR NEW.login_username IS DISTINCT FROM OLD.login_username;
 END IF;
 IF access_changed AND coalesce(auth.role(),'') NOT IN ('service_role','') AND NOT intake_actor_is_main(auth.uid()) THEN
  RAISE EXCEPTION 'Only Admin can change account access' USING ERRCODE='42501'; END IF;
 IF NEW.account_disabled THEN
  IF NEW.email='pin-admin@system.ireport.local' THEN RAISE EXCEPTION 'The system Admin account is protected'; END IF;
  IF TG_OP='UPDATE' THEN
   IF OLD.email='pin-admin@system.ireport.local' THEN RAISE EXCEPTION 'The system Admin account is protected'; END IF;
  END IF;
  NEW.status:='off_duty'; NEW.disabled_at:=coalesce(NEW.disabled_at,now());
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER profile_account_access_guard BEFORE INSERT OR UPDATE ON profiles FOR EACH ROW EXECUTE FUNCTION guard_profile_account_access();

CREATE OR REPLACE FUNCTION public.workflow_require_actor_identity(p_actor_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF p_actor_id IS NULL THEN RAISE EXCEPTION 'A verified actor is required' USING ERRCODE='42501'; END IF;
 IF coalesce(auth.role(),'')<>'service_role' AND auth.uid() IS DISTINCT FROM p_actor_id THEN
  RAISE EXCEPTION 'Actor identity does not match the authenticated user' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT 1 FROM profiles WHERE id=p_actor_id AND account_disabled) THEN
  RAISE EXCEPTION 'account_disabled: This account has been disabled. Use the current station account.' USING ERRCODE='42501'; END IF;
END $$;

CREATE FUNCTION public.skip_disabled_notification_recipient() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM profiles WHERE id=NEW.recipient_id AND account_disabled) THEN RETURN NULL; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER disabled_notification_recipient_guard BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION skip_disabled_notification_recipient();

CREATE FUNCTION public.standardize_station_accounts(p_actor_id uuid,p_account_ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE previous_accounts jsonb; disabled_ids uuid[]; changed_count integer; review record; replacement uuid;
BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 IF NOT intake_actor_is_main(p_actor_id) THEN RAISE EXCEPTION 'Only Admin can standardize station accounts' USING ERRCODE='42501'; END IF;
 IF cardinality(p_account_ids)<>6 OR (SELECT count(DISTINCT id) FROM profiles WHERE id=ANY(p_account_ids))<>6 THEN
  RAISE EXCEPTION 'Select the six standard station accounts'; END IF;
 IF (SELECT count(DISTINCT p.station_id) FROM profiles p WHERE id=ANY(p_account_ids))<>3
  OR (SELECT count(DISTINCT (p.station_id,p.role)) FROM profiles p WHERE id=ANY(p_account_ids))<>6
  OR EXISTS(SELECT 1 FROM profiles p JOIN agencies a ON a.id=p.agency_id JOIN agency_stations s ON s.id=p.station_id
      JOIN auth.users u ON u.id=p.id WHERE p.id=ANY(p_account_ids)
       AND (p.role NOT IN ('Chief','Desk Officer') OR s.agency_id<>p.agency_id
        OR p.login_username IS DISTINCT FROM lower(a.short_name)||CASE WHEN p.role='Chief' THEN 'chief' ELSE 'desk' END
        OR coalesce(u.raw_app_meta_data->>'ireport_station_account','false')<>'true')) THEN
  RAISE EXCEPTION 'Standard accounts must match their station, agency, username, and role'; END IF;
 SELECT jsonb_agg(jsonb_build_object('id',id,'name',display_name,'email',email,'role',role,'station_id',station_id,'status',status)),array_agg(id)
  INTO previous_accounts,disabled_ids FROM profiles WHERE role IN ('Chief','Desk Officer')
   AND email<>'pin-admin@system.ireport.local' AND NOT(id=ANY(p_account_ids)) AND NOT account_disabled;
 UPDATE profiles SET account_disabled=true,disabled_at=now(),disabled_reason='Replaced by standard station accounts',status='off_duty'
  WHERE id=ANY(coalesce(disabled_ids,'{}'::uuid[]));
 GET DIAGNOSTICS changed_count=ROW_COUNT;
 UPDATE profiles SET account_disabled=false,disabled_at=NULL,disabled_reason=NULL,status='available' WHERE id=ANY(p_account_ids);
 -- Move only open supervisory responsibility. Completed reviews retain their original actor.
 FOR review IN SELECT c.* FROM chief_incident_reviews c JOIN profiles p ON p.id=c.lead_chief_id
   WHERE c.status IN ('pending','acknowledged','admin_fallback') AND p.account_disabled FOR UPDATE OF c LOOP
  SELECT id INTO replacement FROM profiles WHERE id=ANY(p_account_ids) AND station_id=review.station_id AND role='Chief';
  UPDATE chief_incident_reviews SET lead_chief_id=replacement,status=CASE WHEN replacement IS NULL THEN 'admin_fallback' ELSE 'pending' END,
    acknowledged_at=NULL,revision=revision+1,updated_at=now() WHERE incident_id=review.incident_id;
  PERFORM workflow_store_activity('chief-account-consolidation:'||review.incident_id||':'||(review.revision+1),review.incident_id,
   'workflow_chief_review_reassigned',p_actor_id,now(),jsonb_build_object('previous_chief_id',review.lead_chief_id,'lead_chief_id',replacement,'reason','standard_station_accounts'));
 END LOOP;
 INSERT INTO security_logs(user_id,action,entity_type,details,created_at)
  VALUES(p_actor_id,'station_accounts_standardized','user',jsonb_build_object('active_account_ids',p_account_ids,'disabled_accounts',coalesce(previous_accounts,'[]'::jsonb),'history_preserved',true),now());
 RETURN jsonb_build_object('disabled_count',changed_count,'disabled_ids',coalesce(disabled_ids,'{}'::uuid[]),'active_account_ids',p_account_ids);
END $$;
REVOKE ALL ON FUNCTION standardize_station_accounts(uuid,uuid[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION standardize_station_accounts(uuid,uuid[]) TO authenticated,service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
