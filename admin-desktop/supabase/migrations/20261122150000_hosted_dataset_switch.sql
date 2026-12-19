BEGIN;

CREATE TABLE ireport_demo_control.cloud_archives (
  slot text NOT NULL CHECK (slot IN ('demo', 'old', 'demo_before_reset')),
  relation text NOT NULL,
  columns text[] NOT NULL,
  rows jsonb NOT NULL CHECK (jsonb_typeof(rows) = 'array'),
  PRIMARY KEY (slot, relation)
);

ALTER TABLE ireport_demo_control.switch_requests
  ADD COLUMN hosted boolean NOT NULL DEFAULT false;

CREATE FUNCTION ireport_demo_control.archive_scope()
RETURNS TABLE(relation text, owner_column text, operational boolean)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT format('%I.%I', n.nspname, c.relname), NULL::text, true
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relispartition
    AND c.relname NOT IN ('agencies','agency_capabilities','agency_resources','agency_stations',
      'dispatch_capabilities','dispatch_review_settings','geofence_boundary','profiles','spatial_ref_sys','system_settings')
  UNION ALL VALUES
    ('auth.users','id',false), ('auth.identities','user_id',false),
    ('auth.mfa_factors','user_id',false), ('auth.webauthn_credentials','user_id',false),
    ('public.profiles','id',false), ('public.agency_resources',NULL,false);
$$;

CREATE FUNCTION ireport_demo_control.archive_columns(p_relation text)
RETURNS text[] LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT array_agg(attname::text ORDER BY attnum) FROM pg_catalog.pg_attribute
  WHERE attrelid=to_regclass(p_relation) AND attnum>0 AND NOT attisdropped AND attgenerated='';
$$;

CREATE FUNCTION ireport_demo_control.cloud_status()
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object('active', d.active, 'canResetDemo', true, 'counts', jsonb_build_object(
    'incidents', (SELECT count(*) FROM public.incidents),
    'residents', (SELECT count(*) FROM public.profiles WHERE role='Resident'),
    'field_officers', (SELECT count(*) FROM public.profiles WHERE role='Field Officer')))
  FROM ireport_demo_control.dataset_state d WHERE d.singleton AND d.archives->>'hosted'='true';
$$;

CREATE FUNCTION ireport_demo_control.verify_restored_references()
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE reference record; restorable boolean;
BEGIN
  FOR reference IN
    SELECT con.conname, con.conrelid::regclass child, con.confrelid::regclass parent,
      string_agg(format('c.%I IS NOT NULL', ca.attname), ' AND ') present,
      string_agg(format('c.%I=p.%I', ca.attname, pa.attname), ' AND ') matching
    FROM pg_catalog.pg_constraint con
    JOIN ireport_demo_control.archive_scope() s ON to_regclass(s.relation)=con.conrelid
    JOIN LATERAL unnest(con.conkey, con.confkey) k(child, parent) ON true
    JOIN pg_catalog.pg_attribute ca ON ca.attrelid=con.conrelid AND ca.attnum=k.child
    JOIN pg_catalog.pg_attribute pa ON pa.attrelid=con.confrelid AND pa.attnum=k.parent
    WHERE con.contype='f'
    GROUP BY con.oid, con.conname, con.conrelid, con.confrelid
  LOOP
    EXECUTE format('SELECT NOT EXISTS(SELECT 1 FROM %s c WHERE %s AND NOT EXISTS (SELECT 1 FROM %s p WHERE %s))',
      reference.child, reference.present, reference.parent, reference.matching) INTO restorable;
    IF NOT restorable THEN
      RAISE EXCEPTION 'The saved dataset has a missing reference (%).',reference.conname;
    END IF;
  END LOOP;
END;
$$;

CREATE FUNCTION ireport_demo_control.apply_hosted_dataset(p_operation text, p_expected text, p_target text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  active text;
  save_slot text;
  tables text;
  entry record;
  columns_sql text;
  captured jsonb;
  inserted bigint;
  current_last bigint;
  largest bigint;
BEGIN
  IF NOT pg_try_advisory_xact_lock(190466911,1) THEN
    RAISE EXCEPTION 'A dataset change is already in progress.';
  END IF;
  SELECT d.active INTO active FROM ireport_demo_control.dataset_state d
    WHERE singleton AND archives->>'hosted'='true' FOR UPDATE;
  IF active IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION 'The active dataset changed. Refresh Settings and try again.';
  END IF;
  IF p_operation='switch' THEN
    IF p_target NOT IN ('demo','old') OR p_target=active
       OR NOT EXISTS (SELECT 1 FROM ireport_demo_control.cloud_archives WHERE slot=p_target AND relation='public.incidents') THEN
      RAISE EXCEPTION 'The requested dataset archive is not available.';
    END IF;
    save_slot := active;
  ELSIF p_operation='reset_demo' AND active='demo' THEN
    save_slot := 'demo_before_reset';
  ELSE
    RAISE EXCEPTION 'Switch to Demo before resetting.';
  END IF;

  SELECT string_agg(relation, ', ' ORDER BY relation) INTO tables
    FROM ireport_demo_control.archive_scope() WHERE operational;
  PERFORM set_config('lock_timeout','5s',true);
  EXECUTE 'LOCK TABLE ' || tables ||
    ', public.profiles, public.agency_resources, auth.users, auth.identities, auth.mfa_factors, auth.webauthn_credentials IN ACCESS EXCLUSIVE MODE';
  IF EXISTS (SELECT 1 FROM public.call_sessions WHERE status IN ('ringing','active')) THEN
    RAISE EXCEPTION 'End active or ringing calls before changing datasets.';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users u LEFT JOIN public.profiles p ON p.id=u.id
    WHERE p.id IS NULL AND NOT u.is_anonymous) THEN
    RAISE EXCEPTION 'An unclassified Auth account needs review before changing datasets.';
  END IF;
  CREATE TEMP TABLE ireport_hosted_removed_users ON COMMIT DROP AS
    SELECT u.id FROM auth.users u LEFT JOIN public.profiles p ON p.id=u.id
    WHERE p.role IN ('Resident','Field Officer') OR (p.id IS NULL AND u.is_anonymous);

  DELETE FROM ireport_demo_control.cloud_archives WHERE slot=save_slot;
  FOR entry IN SELECT * FROM ireport_demo_control.archive_scope() LOOP
    SELECT string_agg(format('%I', c), ', ') INTO columns_sql
      FROM unnest(ireport_demo_control.archive_columns(entry.relation)) c;
    EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(r)),''[]''::jsonb) FROM (SELECT %s FROM %s %s) r',
      columns_sql, entry.relation, CASE WHEN entry.owner_column IS NULL THEN ''
      ELSE format('WHERE %I IN (SELECT id FROM pg_temp.ireport_hosted_removed_users)',entry.owner_column) END)
      INTO captured;
    INSERT INTO ireport_demo_control.cloud_archives VALUES
      (save_slot,entry.relation,ireport_demo_control.archive_columns(entry.relation),captured);
  END LOOP;

  EXECUTE 'TRUNCATE ' || tables || ' CONTINUE IDENTITY RESTRICT';
  DELETE FROM auth.users WHERE id IN (SELECT id FROM pg_temp.ireport_hosted_removed_users);
  UPDATE public.agency_resources SET status='available',updated_at=now() WHERE status='deployed';
  IF EXISTS (SELECT 1 FROM public.profiles WHERE role IN ('Resident','Field Officer'))
     OR EXISTS (SELECT 1 FROM auth.users WHERE is_anonymous) THEN
    RAISE EXCEPTION 'The previous dataset could not be cleared.';
  END IF;

  IF p_operation='switch' THEN
    SET LOCAL session_replication_role = replica;
    FOR entry IN
      SELECT a.*, s.owner_column FROM ireport_demo_control.cloud_archives a
      LEFT JOIN ireport_demo_control.archive_scope() s USING(relation)
      WHERE a.slot=p_target
      ORDER BY CASE WHEN a.relation='auth.users' THEN 0
        WHEN a.relation LIKE 'auth.%' THEN 1 WHEN a.relation='public.profiles' THEN 2 ELSE 3 END
    LOOP
      IF NOT coalesce(entry.columns <@ ireport_demo_control.archive_columns(entry.relation),false)
         OR NOT EXISTS (SELECT 1 FROM ireport_demo_control.archive_scope() s WHERE s.relation=entry.relation) THEN
        RAISE EXCEPTION 'The saved dataset schema no longer matches (%).',entry.relation;
      END IF;
      SELECT string_agg(format('%I', c), ', ') INTO columns_sql FROM unnest(entry.columns) c;
      IF entry.relation='public.agency_resources' THEN
        UPDATE public.agency_resources a SET status=r.status, updated_at=r.updated_at
        FROM jsonb_populate_recordset(NULL::public.agency_resources,entry.rows) r WHERE a.id=r.id;
      ELSE
        EXECUTE format('INSERT INTO %s (%s) OVERRIDING SYSTEM VALUE SELECT %s FROM jsonb_populate_recordset(NULL::%s,$1)',
          entry.relation,columns_sql,columns_sql,entry.relation) USING entry.rows;
        GET DIAGNOSTICS inserted=ROW_COUNT;
        IF inserted <> jsonb_array_length(entry.rows) THEN
          RAISE EXCEPTION 'The saved row count did not match for %.',entry.relation;
        END IF;
      END IF;
    END LOOP;
    SET LOCAL session_replication_role = origin;
    PERFORM ireport_demo_control.verify_restored_references();
    -- Keep identifiers increasing across archived datasets, including imported legacy rows.
    FOR entry IN SELECT d.objid::regclass sequence, d.refobjid::regclass relation, a.attname, q.seqincrement
      FROM pg_catalog.pg_depend d JOIN pg_catalog.pg_sequence q ON q.seqrelid=d.objid
      JOIN pg_catalog.pg_attribute a ON a.attrelid=d.refobjid AND a.attnum=d.refobjsubid
      JOIN ireport_demo_control.archive_scope() s ON to_regclass(s.relation)=d.refobjid AND s.operational
      WHERE d.deptype IN ('a','i') AND q.seqincrement>0
    LOOP
      EXECUTE format('SELECT last_value FROM %s',entry.sequence) INTO current_last;
      EXECUTE format('SELECT max(%I)::bigint FROM %s',entry.attname,entry.relation) INTO largest;
      IF largest IS NOT NULL AND largest>=current_last THEN
        EXECUTE format('ALTER SEQUENCE %s RESTART WITH %s',entry.sequence,largest+entry.seqincrement);
      END IF;
    END LOOP;
    UPDATE ireport_demo_control.dataset_state SET active=p_target WHERE singleton;
  END IF;
  DROP TABLE pg_temp.ireport_hosted_removed_users;
  RETURN ireport_demo_control.cloud_status();
END;
$$;

CREATE FUNCTION ireport_demo_control.run_hosted_request()
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE request ireport_demo_control.switch_requests%ROWTYPE; result jsonb;
BEGIN
  SELECT * INTO request FROM ireport_demo_control.switch_requests
    WHERE hosted AND state='queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE ireport_demo_control.switch_requests SET state='running',stage='backup' WHERE id=request.id;
  BEGIN
    result := ireport_demo_control.apply_hosted_dataset(request.operation,request.expected,request.target);
    UPDATE ireport_demo_control.switch_requests SET state='succeeded',stage='verify',result=run_hosted_request.result WHERE id=request.id;
  EXCEPTION WHEN OTHERS THEN
    RAISE LOG 'Hosted dataset change failed (%) %',SQLSTATE,SQLERRM;
    UPDATE ireport_demo_control.switch_requests SET state='failed',error=CASE
      WHEN SQLSTATE='P0001' THEN SQLERRM ELSE 'Supabase could not complete the dataset change. Refresh and retry.' END
      WHERE id=request.id;
  END;
END;
$$;

CREATE FUNCTION public.ireport_hosted_dataset(
  p_action text, p_id uuid DEFAULT NULL, p_expected text DEFAULT NULL, p_target text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE request ireport_demo_control.switch_requests%ROWTYPE; snapshot jsonb; next_mode text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=auth.uid() AND NOT p.account_disabled
    AND (p.role='Admin' OR (p.email='pin-admin@system.ireport.local'
      AND auth.jwt()->'app_metadata'->>'ireport_pin_admin'='true'))) THEN
    RAISE EXCEPTION 'Sign in as Admin to manage datasets.' USING ERRCODE='42501';
  END IF;
  IF p_action='status' THEN
    snapshot := ireport_demo_control.cloud_status();
    IF snapshot IS NULL THEN RAISE EXCEPTION 'The hosted dataset switch is not ready.'; END IF;
    RETURN snapshot;
  END IF;
  IF p_id IS NULL OR p_action IS NULL OR p_action NOT IN ('switch','reset_demo','request') THEN
    RAISE EXCEPTION 'Invalid dataset request.';
  END IF;
  IF p_action IN ('switch','reset_demo') THEN
    PERFORM pg_advisory_xact_lock(190466911,3);
    next_mode := CASE WHEN p_action='reset_demo' THEN 'old' ELSE p_target END;
    SELECT * INTO request FROM ireport_demo_control.switch_requests WHERE id=p_id AND hosted;
    IF FOUND THEN
      IF request.operation IS DISTINCT FROM p_action OR request.expected IS DISTINCT FROM p_expected
         OR request.target IS DISTINCT FROM next_mode THEN
        RAISE EXCEPTION 'This request ID belongs to a different dataset change.';
      END IF;
    ELSE
      snapshot := ireport_demo_control.cloud_status();
      IF snapshot IS NULL OR p_expected IS NULL OR snapshot->>'active'<>p_expected THEN
        RAISE EXCEPTION 'The active dataset changed. Refresh Settings and try again.';
      END IF;
      IF p_action='reset_demo' AND p_expected<>'demo'
         OR p_action='switch' AND (next_mode IS NULL OR next_mode NOT IN ('old','demo') OR next_mode=p_expected) THEN
        RAISE EXCEPTION 'Choose the other dataset or switch to Demo before resetting.';
      END IF;
      IF EXISTS (SELECT 1 FROM ireport_demo_control.switch_requests WHERE state IN ('queued','running')) THEN
        RAISE EXCEPTION 'A dataset change is already in progress.';
      END IF;
      INSERT INTO ireport_demo_control.switch_requests(id,expected,target,operation,hosted,stage)
      VALUES(p_id,p_expected,next_mode,p_action,true,'prepare') RETURNING * INTO request;
    END IF;
  ELSE
    SELECT * INTO request FROM ireport_demo_control.switch_requests WHERE id=p_id AND hosted;
    IF NOT FOUND THEN RAISE EXCEPTION 'Dataset request was not found.'; END IF;
  END IF;
  RETURN jsonb_build_object('state',request.state,'stage',request.stage,'result',request.result,'error',request.error);
END;
$$;

REVOKE ALL ON FUNCTION public.ireport_hosted_dataset(text,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.ireport_hosted_dataset(text,uuid,text,text) TO authenticated;

SELECT cron.schedule('ireport-hosted-dataset-switch','15 seconds','SELECT ireport_demo_control.run_hosted_request()');
NOTIFY pgrst,'reload schema';
COMMIT;
