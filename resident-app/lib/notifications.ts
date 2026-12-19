import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { supabase } from './supabase';

// Configure how notifications appear when app is in foreground
// This ensures notifications show in system tray even when app is open
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    // Always show notifications in system tray like other apps
    return {
      shouldShowAlert: true,
      shouldPlaySound: true,
      shouldSetBadge: true,
      shouldShowBanner: true,
      shouldShowList: true,
    };
  },
});

// Set up Android notification channel with sound and vibration
if (Platform.OS === 'android') {
  Notifications.setNotificationChannelAsync('ireport_notifications', {
    name: 'iReport Notifications',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 250, 250], // Vibrate pattern
    sound: 'default', // Use default notification sound
    enableVibrate: true,
    enableLights: true,
    lightColor: '#4A5F5C',
  });
}

/**
 * Check if push notifications are available and permissions are granted
 */
export async function checkNotificationPermissions(): Promise<{
  available: boolean;
  granted: boolean;
  canAskAgain: boolean;
}> {
  if (!Device.isDevice) {
    return { available: false, granted: false, canAskAgain: false };
  }

  const { status, canAskAgain } = await Notifications.getPermissionsAsync();
  return {
    available: true,
    granted: status === 'granted',
    canAskAgain: canAskAgain ?? true,
  };
}

/**
 * Get the current device's push token without registering
 * Useful for diagnostics
 */
export async function getCurrentPushToken(): Promise<{ success: boolean; token?: string; error?: string }> {
  if (!Device.isDevice) {
    return { success: false, error: 'Physical device required' };
  }

  const { status } = await Notifications.getPermissionsAsync();
  if (status !== 'granted') {
    return { success: false, error: 'Permission not granted' };
  }

  try {
    const tokenData = await Notifications.getDevicePushTokenAsync();
    return { success: true, token: tokenData.data };
  } catch (error: any) {
    return { success: false, error: error.message || 'Failed to get token' };
  }
}

/**
 * Check if a token is registered in the database
 */
export async function isTokenRegistered(token: string): Promise<boolean> {
  try {
    const { data, error } = await supabase
      .from('push_tokens')
      .select('token')
      .eq('token', token)
      .single();
    
    return !error && !!data;
  } catch (error) {
    console.error('[Notifications] Error checking token registration:', error);
    return false;
  }
}

/**
 * Get comprehensive push notification status for diagnostics
 */
export async function getPushNotificationStatus(userId?: string): Promise<{
  deviceSupported: boolean;
  permissionGranted: boolean;
  hasToken: boolean;
  token?: string;
  tokenRegistered: boolean;
  error?: string;
}> {
  const result = {
    deviceSupported: Device.isDevice,
    permissionGranted: false,
    hasToken: false,
    tokenRegistered: false,
  };

  if (!Device.isDevice) {
    return { ...result, error: 'Physical device required' };
  }

  // Check permissions
  const { status } = await Notifications.getPermissionsAsync();
  result.permissionGranted = status === 'granted';

  if (!result.permissionGranted) {
    return { ...result, error: 'Permission not granted' };
  }

  // Try to get token
  try {
    const tokenData = await Notifications.getDevicePushTokenAsync();
    const token = tokenData.data;
    result.hasToken = true;

    // Check if token is in database
    const registered = await isTokenRegistered(token);
    result.tokenRegistered = registered;

    return { ...result, token };
  } catch (error: any) {
    return { ...result, error: error.message || 'Failed to get token' };
  }
}

/**
 * Register for push notifications and store token in Supabase
 * Returns an object with success status and optional error message
 */
export async function registerForPushNotifications(
  userId?: string,
  deviceId?: string
): Promise<{ success: boolean; token?: string; error?: string }> {
  // Push notifications only work on physical devices
  if (!Device.isDevice) {
    console.log('[Notifications] Must use physical device for push notifications');
    return { success: false, error: 'Physical device required' };
  }

  // Check/request permissions
  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;

  if (existingStatus !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }

  if (finalStatus !== 'granted') {
    console.log('[Notifications] Permission not granted');
    return { success: false, error: 'Permission denied' };
  }

  // Get native device push token (FCM for Android, APNs for iOS)
  // This works even when app is closed, unlike Expo push tokens
  let retries = 3;
  let lastError: any = null;

  console.log('[Notifications] Starting token registration for userId:', userId);

  while (retries > 0) {
    try {
      console.log(`[Notifications] Attempt ${4 - retries}/3 - Getting native push token...`);
      const tokenData = await Notifications.getDevicePushTokenAsync();
      const pushToken = tokenData.data;
      console.log('[Notifications] ✓ Native push token obtained:', pushToken);

      // Store token in Supabase
      console.log('[Notifications] Storing token in database...');
      const stored = await storePushToken(pushToken, userId, deviceId);
      
      if (!stored) {
        console.warn('[Notifications] ✗ Token obtained but storage failed');
        return { success: false, token: pushToken, error: 'Storage failed' };
      }

      console.log('[Notifications] ✓ Token successfully registered and stored');
      return { success: true, token: pushToken };
    } catch (error: any) {
      lastError = error;
      retries--;
      console.error(`[Notifications] ✗ Error getting push token (${retries} retries left):`, error.message || error);
      
      if (retries > 0) {
        // Wait before retrying (exponential backoff)
        const delay = (4 - retries) * 1000;
        console.log(`[Notifications] Waiting ${delay}ms before retry...`);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }

  console.error('[Notifications] ✗ All retry attempts failed');
  return { 
    success: false, 
    error: lastError?.message || 'Failed to get push token'
  };
}

/**
 * Store push token in Supabase
 * Returns true if successful, false otherwise
 */
async function storePushToken(token: string, userId?: string, deviceId?: string): Promise<boolean> {
  try {
    // Prefer SECURITY DEFINER RPC so switching accounts on a shared device
    // re-binds the token without triggering push_tokens UPDATE RLS (42501).
    if (userId) {
      const { error: rpcError } = await supabase.rpc('register_push_token', {
        p_token: token,
        p_device_id: deviceId || null,
        p_platform: Platform.OS,
        p_app_type: 'resident',
      });
      if (!rpcError) {
        console.log('[Notifications] Push token registered via RPC');
        return true;
      }
      console.warn('[Notifications] register_push_token RPC failed, falling back to upsert:', rpcError.message);
    }

    const { error } = await supabase
      .from('push_tokens')
      .upsert({
        token,
        user_id: userId || null,
        device_id: deviceId || null,
        platform: Platform.OS,
        app_type: 'resident', // Identify this as resident app
        updated_at: new Date().toISOString(),
      }, {
        onConflict: 'token',
      });

    if (error) {
      console.error('[Notifications] Error storing push token:', error);
      return false;
    } else {
      console.log('[Notifications] Push token stored successfully');
      return true;
    }
  } catch (error) {
    console.error('[Notifications] Exception storing push token:', error);
    return false;
  }
}

/**
 * Remove push token (e.g., on logout or when notifications disabled)
 * Returns true if successful
 */
export async function removePushToken(token: string): Promise<boolean> {
  try {
    const { error } = await supabase
      .from('push_tokens')
      .delete()
      .eq('token', token);
    
    if (error) {
      console.error('[Notifications] Error removing push token:', error);
      return false;
    }
    
    console.log('[Notifications] Push token removed successfully');
    return true;
  } catch (error) {
    console.error('[Notifications] Exception removing push token:', error);
    return false;
  }
}

/**
 * Remove all push tokens for a user (e.g., on logout)
 */
export async function removeAllUserTokens(userId: string): Promise<boolean> {
  try {
    const { error } = await supabase
      .from('push_tokens')
      .delete()
      .eq('user_id', userId);
    
    if (error) {
      console.error('[Notifications] Error removing user tokens:', error);
      return false;
    }
    
    console.log('[Notifications] All user tokens removed successfully');
    return true;
  } catch (error) {
    console.error('[Notifications] Exception removing user tokens:', error);
    return false;
  }
}

/**
 * Add notification listeners
 */
export function addNotificationListeners(
  onNotificationReceived?: (notification: Notifications.Notification) => void,
  onNotificationResponse?: (response: Notifications.NotificationResponse) => void
) {
  // When notification is received while app is in foreground
  const receivedSubscription = Notifications.addNotificationReceivedListener((notification) => {
    console.log('[Notifications] Received:', notification);
    onNotificationReceived?.(notification);
  });

  // When user taps on notification
  const responseSubscription = Notifications.addNotificationResponseReceivedListener((response) => {
    console.log('[Notifications] User tapped:', response);
    onNotificationResponse?.(response);
  });

  return () => {
    receivedSubscription.remove();
    responseSubscription.remove();
  };
}

/**
 * Update app badge count
 */
export async function updateBadgeCount(count: number): Promise<void> {
  try {
    await Notifications.setBadgeCountAsync(count);
  } catch (error) {
    console.error('[Notifications] Error setting badge count:', error);
  }
}

/**
 * Clear app badge
 */
export async function clearBadge(): Promise<void> {
  try {
    await Notifications.setBadgeCountAsync(0);
  } catch (error) {
    console.error('[Notifications] Error clearing badge:', error);
  }
}

/**
 * Get status change message (concise but detailed)
 */
export function getStatusMessage(
  status: string, 
  agencyType?: string, 
  location?: string,
  incidentId?: string | number
): { title: string; body: string } {
  const agency = agencyType?.toUpperCase() || 'Agency';
  const agencyLower = agencyType?.toLowerCase() || 'incident';
  const loc = location ? location.substring(0, 50) : 'your location';

  // Status values: pending, assigned, in_progress, resolved, closed
  switch (status.toLowerCase()) {
    case 'assigned':
      return {
        title: '🚔 Responders Assigned',
        body: `${agency} team assigned to your ${agencyLower} report at ${loc}.`,
      };
    case 'in_progress':
      return {
        title: 'Response In Progress',
        body: `${agency} is responding to your report at ${loc}.`,
      };
    case 'resolved':
      return {
        title: '✅ Incident Resolved',
        body: `Your ${agencyLower} report has been resolved. Thank you for helping keep our community safe!`,
      };
    case 'closed':
      return {
        title: '📋 Case Closed',
        body: `Your ${agencyLower} report${incidentId ? ` (#${incidentId})` : ''} has been officially closed.`,
      };
    default:
      return {
        title: '📢 Status Update',
        body: `Your ${agencyLower} report status changed to: ${status}`,
      };
  }
}

/** Remove only this signed-in account's registration for this device. */
export async function removeDevicePushTokens(deviceId: string, userId: string): Promise<boolean> {
  const { error } = await supabase.from('push_tokens').delete().eq('device_id', deviceId).eq('user_id', userId);
  return !error;
}
