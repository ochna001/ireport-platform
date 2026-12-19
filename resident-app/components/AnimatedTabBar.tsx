import { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { FilePlus, SquareCheckBig, UserRound } from 'lucide-react-native';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Design } from '../constants/designTokens';
import { useResidentDesignScale } from '../hooks/useResidentDesignScale';
import { isVisibleResidentTabRoute, resolveResidentTabFocusRoute } from '../lib/residentTabNavigation';

function getIcon(name: string) {
  switch (name) {
    case 'index':
      return FilePlus;
    case 'reports':
      return SquareCheckBig;
    case 'profile':
      return UserRound;
    default:
      return FilePlus;
  }
}

function getLabel(
  routeKey: string,
  title?: string,
  label?: unknown,
) {
  if (typeof label === 'string' || typeof label === 'number') return String(label);
  return title || routeKey;
}

export default function AnimatedTabBar({ state, descriptors, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const { value, font, touch } = useResidentDesignScale();
  const currentRouteName = state.routes[state.index]?.name;
  const focusedRouteName = resolveResidentTabFocusRoute(currentRouteName);
  const routes = state.routes.filter((route) => isVisibleResidentTabRoute(route.name));

  return (
    <View
      style={{
        width: '100%',
        backgroundColor: Design.card,
        borderTopWidth: 1,
        borderTopColor: Design.line,
        paddingTop: value(6),
        paddingBottom: Math.max(value(10), insets.bottom),
      }}
    >
      <View style={styles.row}>
        {routes.map((route) => {
          const { options } = descriptors[route.key];
          const focused = focusedRouteName === route.name;
          const label = getLabel(route.name, options.title as string | undefined, options.tabBarLabel);
          const Icon = getIcon(route.name);
          const onPress = () => {
            const event = navigation.emit({
              type: 'tabPress',
              target: route.key,
              canPreventDefault: true,
            });
            if (!focused && !event.defaultPrevented) navigation.navigate(route.name);
          };

          return (
            <Pressable
              key={route.key}
              accessibilityRole="button"
              accessibilityState={{ selected: focused }}
              accessibilityLabel={options.tabBarAccessibilityLabel || label}
              onPress={onPress}
              onLongPress={() => navigation.emit({ type: 'tabLongPress', target: route.key })}
              style={({ pressed }) => [
                styles.item,
                { minHeight: touch(34, 44), paddingTop: value(2) },
                pressed && styles.pressed,
              ]}
            >
              {focused && (
                <View
                  style={{
                    position: 'absolute',
                    top: -value(7),
                    left: '35%',
                    right: '35%',
                    height: value(3),
                    borderRadius: value(2),
                    backgroundColor: Design.accent,
                  }}
                />
              )}
              <Icon
                size={value(16)}
                color={focused ? Design.brand : Design.navMuted}
                strokeWidth={focused ? 2.3 : 2}
                accessibilityElementsHidden
              />
              <Text
                numberOfLines={1}
                style={{
                  marginTop: value(1),
                  fontSize: font(10),
                  lineHeight: font(13),
                  color: focused ? Design.brand : Design.navMuted,
                  fontWeight: focused ? '600' : '400',
                }}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
  },
  item: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.7,
  },
});
