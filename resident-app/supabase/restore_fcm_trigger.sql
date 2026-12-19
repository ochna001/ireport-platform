-- Drop the test trigger
DROP TRIGGER IF EXISTS notify_push_on_insert ON public.notifications;

-- Restore the real FCM push notification trigger
CREATE OR REPLACE FUNCTION public.send_push_notification()
RETURNS trigger AS $$
DECLARE
  token_rec RECORD;
  request_body JSONB;
  recent_push_count INTEGER;
  edge_url TEXT;
BEGIN
  edge_url := 'https://agghqjkyzpkxvlvurjpj.functions.supabase.co/send-fcm';

  FOR token_rec IN
    SELECT token, platform, COALESCE(app_type, 'resident') AS app_type
    FROM public.push_tokens
    WHERE user_id = NEW.recipient_id
      AND token IS NOT NULL
  LOOP
    -- Rate limiting
    SELECT COUNT(*) INTO recent_push_count
    FROM public.push_notification_log pnl
    WHERE pnl.push_token = token_rec.token
      AND pnl.created_at > NOW() - INTERVAL '5 seconds';
    
    IF recent_push_count > 0 THEN
      INSERT INTO public.push_notification_log (
        notification_id, recipient_id, push_token, success, error_message
      ) VALUES (
        NEW.id, NEW.recipient_id, token_rec.token, false, 'Rate limit: skipped (5s cooldown)'
      );
      CONTINUE;
    END IF;

    BEGIN
      IF token_rec.platform = 'android' OR (token_rec.platform IS NULL AND token_rec.token NOT LIKE 'ExponentPushToken%') THEN
        -- Send to FCM via Edge Function
        request_body := jsonb_build_object(
          'token', token_rec.token,
          'title', COALESCE(NEW.title, 'Notification'),
          'body', COALESCE(NEW.body, ''),
          'data', jsonb_build_object(
            'incident_id', COALESCE(NEW.incident_id::text, ''),
            'notification_id', NEW.id::text,
            'title', COALESCE(NEW.title, 'Notification'),
            'body', COALESCE(NEW.body, '')
          ),
          'app_type', token_rec.app_type
        );

        PERFORM net.http_post(
          url := edge_url,
          headers := '{"Content-Type":"application/json","x-edge-secret":"edge_fcm_9Xq1kS2kPpR6wYz"}'::jsonb,
          body := request_body
        );

        INSERT INTO public.push_notification_log (
          notification_id, recipient_id, push_token, success
        ) VALUES (
          NEW.id, NEW.recipient_id, token_rec.token, true
        );
      ELSE
        -- Send to Expo
        request_body := jsonb_build_object(
          'to', token_rec.token,
          'title', COALESCE(NEW.title, 'Notification'),
          'body', COALESCE(NEW.body, ''),
          'sound', 'default',
          'priority', 'high',
          'channelId', 'ireport_notifications',
          'data', jsonb_build_object(
            'incident_id', NEW.incident_id,
            'notification_id', NEW.id
          )
        );

        PERFORM net.http_post(
          url := 'https://exp.host/--/api/v2/push/send',
          headers := '{"Content-Type":"application/json"}'::jsonb,
          body := request_body
        );

        INSERT INTO public.push_notification_log (
          notification_id, recipient_id, push_token, success
        ) VALUES (
          NEW.id, NEW.recipient_id, token_rec.token, true
        );
      END IF;

    EXCEPTION WHEN OTHERS THEN
      INSERT INTO public.push_notification_log (
        notification_id, recipient_id, push_token, success, error_message
      ) VALUES (
        NEW.id, NEW.recipient_id, token_rec.token, false, SQLERRM
      );
    END;
  END LOOP;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions;

-- Create the trigger
CREATE TRIGGER notify_push_on_insert
AFTER INSERT ON public.notifications
FOR EACH ROW
EXECUTE FUNCTION public.send_push_notification();

-- Ensure it's enabled
ALTER TABLE public.notifications ENABLE TRIGGER notify_push_on_insert;
