import { router, Tabs } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Pressable, Text, type ColorValue } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { PredictionProvider } from '../state/PredictionContext';
import { C } from '../theme';

type IconName = 'bets' | 'live' | 'predict' | 'more';

function Icon({ name, color }: { name: IconName; color: ColorValue }) {
  const p = { stroke: color, strokeWidth: 2, fill: 'none', strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24">
      {name === 'bets' && (
        <>
          <Rect x={4} y={3} width={16} height={18} rx={3} {...p} />
          <Path d="M8 8h8M8 12h8M8 16h4" {...p} />
        </>
      )}
      {name === 'live' && (
        <>
          <Circle cx={12} cy={12} r={3} fill={color} />
          <Path d="M6.3 6.3a8 8 0 0 0 0 11.4M17.7 6.3a8 8 0 0 1 0 11.4" {...p} />
        </>
      )}
      {name === 'predict' && (
        <>
          <Circle cx={12} cy={12} r={8} {...p} />
          <Circle cx={12} cy={12} r={3} {...p} />
        </>
      )}
      {name === 'more' && (
        <>
          <Circle cx={6} cy={12} r={1.6} fill={color} />
          <Circle cx={12} cy={12} r={1.6} fill={color} />
          <Circle cx={18} cy={12} r={1.6} fill={color} />
        </>
      )}
    </Svg>
  );
}

/** Tools live under More: hidden from the tab bar, with a header and a back to More. */
const toolOptions = (title: string) => ({
  href: null,
  title,
  headerShown: true,
  headerStyle: { backgroundColor: C.bg },
  headerTintColor: C.text,
  headerShadowVisible: false,
  headerLeft: () => (
    <Pressable onPress={() => router.navigate('/more')} hitSlop={12} style={{ paddingHorizontal: 16, minHeight: 44, justifyContent: 'center' }}>
      <Text style={{ color: C.blue, fontSize: 16, fontWeight: '600' }}>‹ More</Text>
    </Pressable>
  ),
});

export default function RootLayout() {
  return (
    <PredictionProvider>
      <StatusBar style={C.light ? "dark" : "light"} />
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarStyle: { backgroundColor: C.bg, borderTopColor: C.border, height: 64, paddingTop: 6 },
          tabBarLabelStyle: { fontSize: 12, fontWeight: '600', marginBottom: 6 },
          tabBarActiveTintColor: C.text,
          tabBarInactiveTintColor: C.faint,
          sceneStyle: { backgroundColor: C.bg },
        }}
      >
        <Tabs.Screen name="index" options={{ title: 'Bets', tabBarIcon: ({ color }) => <Icon name="bets" color={color} /> }} />
        <Tabs.Screen name="live" options={{ title: 'Live', tabBarIcon: ({ color }) => <Icon name="live" color={color} /> }} />
        <Tabs.Screen name="predict" options={{ title: 'Predict', tabBarIcon: ({ color }) => <Icon name="predict" color={color} /> }} />
        <Tabs.Screen name="more" options={{ title: 'More', tabBarIcon: ({ color }) => <Icon name="more" color={color} /> }} />
        <Tabs.Screen name="odds" options={toolOptions('All odds')} />
        <Tabs.Screen name="kelly" options={toolOptions('Kelly calculator')} />
        <Tabs.Screen name="parlay" options={toolOptions('Derivatives')} />
        <Tabs.Screen name="info" options={toolOptions('Model')} />
        <Tabs.Screen name="clv" options={toolOptions('CLV')} />
      </Tabs>
    </PredictionProvider>
  );
}
