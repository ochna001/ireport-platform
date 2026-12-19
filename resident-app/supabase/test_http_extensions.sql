-- Test if extensions.http_post works
SELECT extensions.http_post(
  url := 'https://agghqjkyzpkxvlvurjpj.functions.supabase.co/send-fcm',
  headers := '{"Content-Type":"application/json"}'::jsonb,
  body := '{"token":"test","title":"Test","body":"Test"}'::jsonb
);
