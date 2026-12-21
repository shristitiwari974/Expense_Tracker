import { Tabs } from 'expo-router/js-tabs';
import React from 'react';
import { type ColorValue, Text } from 'react-native';
import { useColors } from '../../src/ui/theme';

const icon = (glyph: string) => ({ color }: { color: ColorValue }) => <Text style={{ color, fontSize: 18 }} accessible={false}>{glyph}</Text>;

export default function TabsLayout() {
  const c = useColors();
  return (
    <Tabs screenOptions={{
      tabBarActiveTintColor: c.primary, tabBarInactiveTintColor: c.textMuted,
      tabBarStyle: { backgroundColor: c.bg, borderTopColor: c.border },
      headerStyle: { backgroundColor: c.bg }, headerTitleStyle: { color: c.text }, headerShadowVisible: false,
    }}>
      <Tabs.Screen name="home" options={{ title: 'Home', tabBarIcon: icon('⌂') }} />
      <Tabs.Screen name="activity" options={{ title: 'Activity', tabBarIcon: icon('☰') }} />
      <Tabs.Screen name="ask" options={{ title: 'Ask AI', tabBarIcon: icon('✦') }} />
      <Tabs.Screen name="reports" options={{ title: 'Reports', tabBarIcon: icon('◔') }} />
      <Tabs.Screen name="profile" options={{ title: 'Profile', tabBarIcon: icon('◉') }} />
    </Tabs>
  );
}
