import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { VehicleView } from '@fleetos/shared-types';
import { MobileApiError } from '../src/lib/mobile-api';
import { useMobileAuth } from '../src/lib/mobile-auth-context';

export default function MobileVehiclesScreen() {
  const { apiCall } = useMobileAuth();
  const [vehicles, setVehicles] = useState<VehicleView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      setVehicles(await apiCall<VehicleView[]>('/vehicles'));
    } catch (err) {
      setError(err instanceof MobileApiError ? err.message : 'Unable to load vehicles.');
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
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {vehicles.length === 0 ? (
        <Text style={styles.muted}>No vehicles registered.</Text>
      ) : (
        vehicles.map((v) => (
          <View key={v.id} style={styles.card}>
            <Text style={styles.reg}>{v.registrationNumber}</Text>
            <Text style={styles.sub}>
              {v.name} · {v.manufacturer ?? 'Make pending'} {v.model ?? ''}{' '}
              {v.year ? `(${v.year})` : ''}
            </Text>
            <Text style={styles.meta}>
              Status: {v.status} · Odometer: {v.odometerKm} km · Driver:{' '}
              {v.assignedDriverName ?? 'Unassigned'}
            </Text>
          </View>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f8fafc' },
  content: { padding: 16, gap: 10 },
  error: { backgroundColor: '#fef2f2', color: '#991b1b', padding: 10, borderRadius: 8 },
  muted: { color: '#475569', fontSize: 14 },
  card: { backgroundColor: '#ffffff', borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#e2e8f0' },
  reg: { fontSize: 16, fontWeight: '700', color: '#0f172a' },
  sub: { fontSize: 13, color: '#334155', marginTop: 2 },
  meta: { fontSize: 12, color: '#64748b', marginTop: 6 },
});
