import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { LiveVehicleTrackingView } from '@fleetos/shared-types';
import { MobileApiError } from '../src/lib/mobile-api';
import { useMobileAuth } from '../src/lib/mobile-auth-context';

export default function MobileTrackingScreen() {
  const { apiCall } = useMobileAuth();
  const [items, setItems] = useState<LiveVehicleTrackingView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      setItems(await apiCall<LiveVehicleTrackingView[]>('/gps/live'));
    } catch (err) {
      setError(err instanceof MobileApiError ? err.message : 'Unable to load tracking.');
    } finally {
      setRefreshing(false);
    }
  }, [apiCall]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load()} />}
    >
      <Text style={styles.notice}>
        Positions reflect authorized vehicle GPS devices only (phone GPS is never substituted for
        fleet hardware).
      </Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {items.map((item) => (
        <View key={item.vehicleId} style={styles.card}>
          <Text style={styles.reg}>
            {item.registrationNumber} — {item.connectionStatus}
          </Text>
          {item.isSimulated ? <Text style={styles.simBadge}>SIMULATED GPS</Text> : null}
          {item.telemetry ? (
            <Text style={styles.meta}>
              {item.telemetry.latitude.toFixed(5)}, {item.telemetry.longitude.toFixed(5)} ·{' '}
              {item.telemetry.speedKmh} km/h · Updated{' '}
              {new Date(item.telemetry.recordedAt).toLocaleString()}
            </Text>
          ) : (
            <Text style={styles.meta}>No GPS telemetry received yet.</Text>
          )}
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f8fafc' },
  content: { padding: 16, gap: 10 },
  notice: { backgroundColor: '#e0f2fe', color: '#0c4a6e', padding: 10, borderRadius: 8, fontSize: 12 },
  error: { backgroundColor: '#fef2f2', color: '#991b1b', padding: 10, borderRadius: 8 },
  card: { backgroundColor: '#ffffff', borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#e2e8f0' },
  reg: { fontSize: 15, fontWeight: '700', color: '#0f172a' },
  simBadge: { color: '#b45309', fontWeight: '700', fontSize: 11, marginTop: 4 },
  meta: { fontSize: 12, color: '#475569', marginTop: 6 },
});
