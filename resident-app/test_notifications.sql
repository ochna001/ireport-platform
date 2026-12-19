-- Check if notifications are being created
SELECT 
    n.id,
    n.recipient_id,
    n.title,
    n.body,
    n.created_at,
    u.email as recipient_email,
    p.display_name as recipient_name
FROM notifications n
LEFT JOIN auth.users u ON n.recipient_id = u.id
LEFT JOIN profiles p ON n.recipient_id = p.id
ORDER BY n.created_at DESC
LIMIT 10;

-- Check push tokens
SELECT 
    pt.id,
    pt.token,
    pt.user_id,
    pt.platform,
    pt.created_at,
    u.email as user_email
FROM push_tokens pt
LEFT JOIN auth.users u ON pt.user_id = u.id
ORDER BY pt.created_at DESC
LIMIT 10;

-- Check push notification logs
SELECT 
    pnl.id,
    pnl.notification_id,
    pnl.recipient_id,
    pnl.success,
    pnl.error_message,
    pnl.created_at
FROM push_notification_log pnl
ORDER BY pnl.created_at DESC
LIMIT 20;

-- Check if push notification trigger exists
SELECT 
    trigger_name,
    event_manipulation,
    event_object_table,
    action_statement
FROM information_schema.triggers
WHERE trigger_name LIKE '%push%'
   OR trigger_name LIKE '%notif%';
