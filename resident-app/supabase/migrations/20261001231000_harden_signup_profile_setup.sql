BEGIN;
-- Save supplied signup details in the same transaction as verification, so a
-- closed app cannot leave a verified account with an empty resident profile.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  dob date;
  resident_age integer;
  resident_phone text;
BEGIN
  IF COALESCE(NEW.is_anonymous, false) THEN RETURN NEW; END IF;
  IF NEW.email IS NOT NULL AND NEW.email_confirmed_at IS NULL
     AND NEW.phone_confirmed_at IS NULL THEN RETURN NEW; END IF;

  BEGIN
    dob := NULLIF(NEW.raw_user_meta_data->>'date_of_birth', '')::date;
    resident_age := date_part('year', age(current_date, dob))::integer;
    IF resident_age NOT BETWEEN 13 AND 120 OR dob > current_date
       OR dob < current_date - interval '120 years' THEN
      dob := NULL; resident_age := NULL;
    END IF;
  EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
    dob := NULL; resident_age := NULL;
  END;

  resident_phone := NULLIF(NEW.raw_user_meta_data->>'phone_number', '');
  IF resident_phone IS NOT NULL THEN
    IF resident_phone !~ '^09[0-9]{9}$' THEN
      resident_phone := NULL;
    ELSE
      PERFORM pg_advisory_xact_lock(hashtextextended(resident_phone, 0));
      IF EXISTS (SELECT 1 FROM public.profiles p
        WHERE regexp_replace(p.phone_number, '[^0-9]', '', 'g') = resident_phone
          AND p.id <> NEW.id) THEN
        resident_phone := NULL;
      END IF;
    END IF;
  END IF;

  INSERT INTO public.profiles (id, email, role, display_name, phone_number, age, date_of_birth)
  VALUES (NEW.id, NEW.email, 'Resident',
    COALESCE(NULLIF(btrim(NEW.raw_user_meta_data->>'full_name'), ''), 'User'),
    resident_phone, resident_age, dob)
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_user_profile_after_signup(
  user_id uuid, p_display_name text, p_phone_number text, p_age integer, p_date_of_birth date
)
RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  resident_phone text := NULLIF(regexp_replace(p_phone_number, '[^0-9]', '', 'g'), '');
  resident_age integer := p_age;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> user_id THEN
    RETURN json_build_object('success', false, 'message', 'You can only update your own profile.');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = user_id
      AND NOT COALESCE(u.is_anonymous, false)
      AND (u.email_confirmed_at IS NOT NULL OR u.phone_confirmed_at IS NOT NULL)) THEN
    RETURN json_build_object('success', false, 'message', 'Verify your account before setting up your profile.');
  END IF;
  IF resident_phone IS NOT NULL THEN
    IF resident_phone !~ '^09[0-9]{9}$' THEN
      RETURN json_build_object('success', false, 'message', 'Enter a valid Philippine mobile number.');
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(resident_phone, 0));
    IF EXISTS (SELECT 1 FROM public.profiles p
        WHERE regexp_replace(p.phone_number, '[^0-9]', '', 'g') = resident_phone AND p.id <> user_id) THEN
      RETURN json_build_object('success', false, 'message', 'This phone number is already associated with an account.');
    END IF;
  END IF;
  IF p_date_of_birth IS NOT NULL THEN
    resident_age := date_part('year', age(current_date, p_date_of_birth))::integer;
  END IF;
  IF resident_age IS NOT NULL AND resident_age NOT BETWEEN 13 AND 120 THEN
    RETURN json_build_object('success', false, 'message', 'Your age must be between 13 and 120.');
  END IF;
  IF p_date_of_birth IS NOT NULL AND (p_date_of_birth > current_date
      OR p_date_of_birth < current_date - interval '120 years') THEN
    RETURN json_build_object('success', false, 'message', 'Enter a valid date of birth.');
  END IF;
  UPDATE public.profiles
  SET display_name = COALESCE(NULLIF(btrim(p_display_name), ''), display_name),
      phone_number = COALESCE(resident_phone, phone_number),
      age = COALESCE(resident_age, age),
      date_of_birth = COALESCE(p_date_of_birth, date_of_birth)
  WHERE id = user_id;
  IF NOT FOUND THEN
    RETURN json_build_object('success', false, 'message', 'Profile not found. Please try again.');
  END IF;
  RETURN json_build_object('success', true, 'message', 'Profile saved.');
END;
$$;
REVOKE ALL ON FUNCTION public.update_user_profile_after_signup(uuid, text, text, integer, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_user_profile_after_signup(uuid, text, text, integer, date) TO authenticated;
COMMIT;
