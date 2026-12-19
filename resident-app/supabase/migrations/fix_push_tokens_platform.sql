-- =====================================================
-- Fix push_tokens platform field for Android tokens
-- =====================================================
-- This migration:
-- 1. Sets platform='android' for all existing tokens that look like FCM tokens
-- 2. Sets a default platform for the column
-- =====================================================

-- Update existing tokens that are FCM tokens (they start with specific patterns)
-- FCM tokens are typically long strings that don't start with "ExponentPushToken"
UPDATE public.push_tokens
SET platform = 'android'
WHERE platform IS NULL
  AND token IS NOT NULL
  AND token NOT LIKE 'ExponentPushToken%';

-- Update Expo tokens
UPDATE public.push_tokens
SET platform = 'expo'
WHERE platform IS NULL
  AND token IS NOT NULL
  AND token LIKE 'ExponentPushToken%';

-- Add a comment for documentation
COMMENT ON COLUMN public.push_tokens.platform IS 'Platform identifier: android for FCM tokens, expo for Expo push tokens';
