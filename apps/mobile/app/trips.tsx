import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { PermissionCode, TripStatus, type TripView } from '@fleetos/shared-types';
import { MobileApiError } from '../src/lib/mobile-api';
import { useMobileAuth } from '../src/lib/mobile-auth-context';

export default function MobileTripsScreen() {
  const { apiCall, hasPermission } = useMobileAuth();
  const [trips, setTrips] = useState<TripView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      setTrips(await apiCall<TripView[]>('/trips'));
    } catch (err) {
      setError(err instanceof MobileApiError ? err.message : 'Unable to load trips.');
    } finally {
      setRefreshing(false);
    }
  }, [apiCall]);

  useEffect(() => {
    void load();
  }, [load]);

  const updateStatus = async (tripId: string, status: TripStatus) => {
    setError(null);
    try {
      await apiCall(`/trips/${tripId}/status`, { method: 'PATCH', body: { status } });
      await load();
    } catch (err) {
      setError(err instanceof MobileApiError ? err.message : 'Unable to update trip status.');
    }
  };

  const canWrite = hasPermission(PermissionCode.TRIPS_WRITE);

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load()} />}
    >
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {trips.map((t) => (
        <View key={t.id} style={styles.card}>
          <Text style={styles.title}>
            {t.origin} → {t.destination}
          </Text>
          <Text style={styles.meta}>
            Status: {t.status} · Vehicle: {t.vehicleRegistration ?? (t.vehicleId ? 'Assigned' : 'Pending')} · Planned:{' '}
            {new Date(t.plannedDeparture).toLocaleString()}
          </Text>
          {canWrite &&
          Boolean(t.vehicleId && t.driverId) &&
          (t.status === TripStatus.PLANNED || t.status === TripStatus.ASSIGNED) ? (
            <Pressable
              style={styles.btn}
              onPress={() => void updateStatus(t.id, TripStatus.IN_PROGRESS)}
            >
              <Text style={styles.btnText}>Start Trip</Text>
            </Pressable>
          ) : null}
          {canWrite && t.status === TripStatus.IN_PROGRESS ? (
            <Pressable
              style={styles.btn}
              onPress={() => void updateStatus(t.id, TripStatus.COMPLETED)}
            >
              <Text style={styles.btnText}>Complete Trip</Text>
            </Pressable>
          ) : null}
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f8fafc' },
  content: { padding: 16, gap: 10 },
  error: { backgroundColor: '#fef2f2', color: '#991b1b', padding: 10, borderRadius: 8 },
  card: { backgroundColor: '#ffffff', borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#e2e8f0' },
  title: { fontSize: 15, fontWeight: '700', color: '#0f172a' },
  meta: { fontSize: 12, color: '#475569', marginTop: 4 },
  btn: { backgroundColor: '#0369a1', borderRadius: 8, padding: 10, alignItems: 'center', marginTop: 10 },
  btnText: { color: '#ffffff', fontWeight: '600', fontSize: 13 },
});
