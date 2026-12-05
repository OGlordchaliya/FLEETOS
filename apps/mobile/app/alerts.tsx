import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { AlertView } from '@fleetos/shared-types';
import { MobileApiError } from '../src/lib/mobile-api';
import { useMobileAuth } from '../src/lib/mobile-auth-context';

export default function MobileAlertsScreen() {
  const { apiCall } = useMobileAuth();
  const [alerts, setAlerts] = useState<AlertView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      setAlerts(await apiCall<AlertView[]>('/alerts'));
    } catch (err) {
      setError(err instanceof MobileApiError ? err.message : 'Unable to load alerts.');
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
      {alerts.length === 0 ? (
        <Text style={styles.muted}>No active alerts.</Text>
      ) : (
        alerts.map((a) => (
          <View key={a.id} style={styles.card}>
            <Text style={styles.priority}>
              {a.priority} · {a.status}
            </Text>
            <Text style={styles.desc}>{a.description}</Text>
            <Text style={styles.meta}>{new Date(a.triggeredAt).toLocaleString()}</Text>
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
  priority: { fontSize: 12, fontWeight: '700', color: '#b45309' },
  desc: { fontSize: 14, color: '#0f172a', marginTop: 4 },
  meta: { fontSize: 11, color: '#64748b', marginTop: 6 },
});
