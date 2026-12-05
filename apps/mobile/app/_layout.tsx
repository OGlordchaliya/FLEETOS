import { Stack } from 'expo-router';
import { MobileAuthProvider } from '../src/lib/mobile-auth-context';

export default function MobileRootLayout() {
  return (
    <MobileAuthProvider>
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: '#0f172a' },
          headerTintColor: '#ffffff',
          headerTitleStyle: { fontWeight: '700' },
        }}
      >
        <Stack.Screen name="index" options={{ title: 'FleetOS' }} />
        <Stack.Screen name="login" options={{ title: 'Sign In' }} />
        <Stack.Screen name="vehicles" options={{ title: 'Vehicles' }} />
        <Stack.Screen name="tracking" options={{ title: 'Live Tracking' }} />
        <Stack.Screen name="trips" options={{ title: 'Trips' }} />
        <Stack.Screen name="alerts" options={{ title: 'Alerts & Maintenance' }} />
        <Stack.Screen name="settings" options={{ title: 'Profile & Settings' }} />
      </Stack>
    </MobileAuthProvider>
  );
}
