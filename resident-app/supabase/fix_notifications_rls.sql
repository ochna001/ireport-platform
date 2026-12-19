-- =====================================================
-- Fix Notifications RLS - Allow System Inserts
-- =====================================================
-- The notifications table was missing an INSERT policy,
-- causing triggers to fail when trying to create notifications
-- during auto-assignment.
-- =====================================================

-- Add INSERT policy for system/triggers to create notifications
CREATE POLICY "System can insert notifications"
    ON public.notifications FOR INSERT
    TO authenticated
    WITH CHECK (true);

-- Alternative: If you want more restrictive, only allow officers to create notifications
-- Uncomment this and comment out the above if preferred:
-- CREATE POLICY "Officers can insert notifications"
--     ON public.notifications FOR INSERT
--     TO authenticated
--     WITH CHECK (
--         EXISTS (
--             SELECT 1 FROM public.profiles
--             WHERE id = auth.uid() AND role IN ('Field Officer', 'Chief', 'Desk Officer')
--         )
--     );

COMMENT ON POLICY "System can insert notifications" ON public.notifications IS 
'Allows triggers and system functions to create notifications for users';
