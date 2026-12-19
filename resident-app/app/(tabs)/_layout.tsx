import { Tabs, usePathname } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Keyboard, View } from 'react-native';
import AnimatedTabBar from '../../components/AnimatedTabBar';
import CameraFab from '../../components/CameraFab';
// import FastReportWidget from '../../components/FastReportWidget'; // DISABLED: chatbot-only reporting
import { Colors } from '../../constants/colors';
import { useCameraReportEntry } from '../../hooks/useCameraReportEntry';
import { isCameraFabVisible } from '../../lib/cameraReportEntry';

/**
 * The persistent camera FAB is rendered here — once, at the navigator level —
 * so its visibility rules stay centralized as the handoff requires. The rule
 * itself lives in `lib/cameraReportEntry` (`isCameraFabVisible`) so it is unit
 * testable without mounting the navigator.
 *
 * Hidden: Report home (it has its own primary Capture button), Account, Updates,
 * guided chat intake, keyboard-open, and every non-tab flow (camera, incident
 * form, confirmation, report details, modals).
 */
export default function TabLayout() {
  const pathname = usePathname();
  const { startCameraReport, capturing } = useCameraReportEntry();
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  useEffect(() => {
    const showSub = Keyboard.addListener('keyboardDidShow', () => setKeyboardOpen(true));
    const hideSub = Keyboard.addListener('keyboardDidHide', () => setKeyboardOpen(false));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const fabVisible = isCameraFabVisible({ pathname, keyboardOpen });

  return (
    <View style={{ flex: 1 }}>
      <Tabs
        initialRouteName="index"
        tabBar={(props) => <AnimatedTabBar {...props} />}
        screenOptions={{
          headerShown: false,
          tabBarStyle: {
            backgroundColor: Colors.white,
            borderTopWidth: 1,
            borderTopColor: Colors.border,
            elevation: 0,
            height: 64,
          },
          tabBarBackground: () => <View style={{ flex: 1, backgroundColor: Colors.white }} />,
          sceneStyle: {
            backgroundColor: Colors.background,
          },
          lazy: false,
        }}>
        <Tabs.Screen
          name="index"
          options={{
            title: 'Report',
          }}
        />
        <Tabs.Screen
          name="chat-report"
          options={{
            title: 'Report Assistant',
            href: null,
          }}
        />
        <Tabs.Screen
          name="reports"
          options={{
            title: 'Updates',
          }}
        />
        <Tabs.Screen
          name="profile"
          options={{
            title: 'Account',
          }}
        />
      </Tabs>
      <CameraFab onPress={startCameraReport} busy={capturing} hidden={!fabVisible} />
      {/* <FastReportWidget /> */}{/* DISABLED: chatbot-only reporting */}
    </View>
  );
}
