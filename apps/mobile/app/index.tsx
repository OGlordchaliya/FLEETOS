import { Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { VehicleStatus } from '@fleetos/shared-types';

export default function MobileHomeScreen() {
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: '#f8fafc',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
    >
      <Text style={{ fontSize: 22, fontWeight: '700', color: '#0f172a' }}>FleetOS Mobile</Text>
      <Text style={{ marginTop: 8, fontSize: 14, color: '#475569', textAlign: 'center' }}>
        Phase 1 foundation ready. Shared status contract: {VehicleStatus.ACTIVE}
      </Text>
      <StatusBar style="auto" />
    </View>
  );
}
