import { router, useFocusEffect } from 'expo-router';
import { Bell } from 'lucide-react-native';
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Design } from '../constants/designTokens';
import { useAuth } from '../contexts/AuthProvider';
import { useResidentDesignScale } from '../hooks/useResidentDesignScale';
import { supabase } from '../lib/supabase';

interface AppHeaderProps {
  title: string;
  subtitle?: string;
  showNotifications?: boolean;
  size?: 'compact' | 'display';
  backgroundColor?: string;
}

export default function AppHeader({
  title,
  subtitle = 'Camarines Norte',
  showNotifications = false,
  size = 'compact',
  backgroundColor = Design.phone,
}: AppHeaderProps) {
  const { session } = useAuth();
  const insets = useSafeAreaInsets();
  const { value, font, touch } = useResidentDesignScale();
  const display = size === 'display';
  const [unreadCount, setUnreadCount] = useState(0);
  const user = session?.user;

  const fetchUnreadCount = useCallback(async () => {
    if (!user) return;
    try {
      const { count, error } = await supabase
        .from('notifications')
        .select('*', { count: 'exact', head: true })
        .eq('recipient_id', user.id)
        .eq('is_read', false);
      if (!error) setUnreadCount(count || 0);
    } catch (error) {
      console.error('Error fetching unread notifications:', error);
    }
  }, [user]);

  useEffect(() => {
    if (showNotifications && user && !user.is_anonymous) {
      fetchUnreadCount();
      const channel = supabase
        .channel('notifications-badge')
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'notifications',
            filter: `recipient_id=eq.${user.id}`,
          },
          fetchUnreadCount,
        )
        .subscribe();
      return () => { channel.unsubscribe(); };
    }
    setUnreadCount(0);
    return undefined;
  }, [user, showNotifications, fetchUnreadCount]);

  useFocusEffect(useCallback(() => {
    if (showNotifications && user && !user.is_anonymous) fetchUnreadCount();
  }, [user, showNotifications, fetchUnreadCount]));

  return (
    <View
      testID="resident-screen-header"
      style={{
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        paddingTop: insets.top + value(6),
        paddingHorizontal: value(16),
        paddingBottom: value(display ? 12 : 10),
        backgroundColor,
      }}
    >
      <View style={styles.titleGroup}>
        <Text
          style={{
            color: Design.ink,
            fontSize: font(display ? 20 : 17),
            lineHeight: font(display ? 24 : 22),
            fontWeight: display ? '700' : '600',
          }}
        >
          {title}
        </Text>
        <Text
          style={{
            color: Design.muted,
            fontSize: font(display ? 10 : 11),
            lineHeight: font(display ? 14 : 14),
            marginTop: value(1),
          }}
        >
          {subtitle}
        </Text>
      </View>
      {showNotifications && user && !user.is_anonymous ? (
        <Pressable
          style={({ pressed }) => [
            {
              width: touch(16, 44),
              height: touch(16, 44),
              alignItems: 'center',
              justifyContent: 'center',
              position: 'relative',
              borderRadius: value(10),
            },
            pressed && styles.pressed,
          ]}
          onPress={() => router.push('/notifications')}
          accessibilityRole="button"
          accessibilityLabel={unreadCount > 0 ? `${unreadCount} unread notifications` : 'Notifications'}
        >
          <Bell size={value(16)} color={Design.muted} accessibilityElementsHidden />
          {unreadCount > 0 && (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{unreadCount > 99 ? '99+' : unreadCount}</Text>
            </View>
          )}
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  titleGroup: {
    flex: 1,
  },
  pressed: {
    opacity: 0.65,
  },
  badge: {
    position: 'absolute',
    top: 3,
    right: 3,
    backgroundColor: '#ff3b30',
    borderRadius: 9,
    minWidth: 17,
    height: 17,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 3,
    borderWidth: 1.5,
    borderColor: '#fff',
  },
  badgeText: {
    color: '#fff',
    fontSize: 9,
    fontWeight: '700',
  },
});
