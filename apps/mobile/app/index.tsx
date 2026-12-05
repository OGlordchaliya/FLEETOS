import React, { useCallback, useEffect, useState } from 'react';
import { Link, useRouter } from 'expo-router';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { DashboardSummaryView } from '@fleetos/shared-types';
import { MobileApiError } from '../src/lib/mobile-api';
import { useMobileAuth } from '../src/lib/mobile-auth-context';

export default function MobileHomeScreen() {
  const router = useRouter();
  const { session, loading, apiCall } = useMobileAuth();
  const [summary, setSummary] = useState<DashboardSummaryView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const loadSummary = useCallback(async () => {
    if (!session) return;
    setRefreshing(true);
    setError(null);
    try {
      setSummary(await apiCall<DashboardSummaryView>('/dashboard/summary'));
    } catch (err) {
      setError(err instanceof MobileApiError ? err.message : 'Unable to reach FleetOS API.');
    } finally {
      setRefreshing(false);
    }
  }, [apiCall, session]);

  useEffect(() => {
    if (!loading && session) {
      void loadSummary();
    }
  }, [loadSummary, loading, session]);

  if (loading) {
    return (
      <View style={styles.center}>
        <Text style={styles.muted}>Restoring secure session...</Text>
      </View>
    );
  }

  if (!session) {
    return (
      <View style={styles.center}>
        <Text style={styles.title}>FleetOS Mobile</Text>
        <Text style={styles.muted}>Sign in to view authorized vehicles, trips, and alerts.</Text>
        <Pressable style={styles.primaryBtn} onPress={() => router.push('/login')}>
          <Text style={styles.primaryBtnText}>Sign In</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void loadSummary()} />}
    >
      <Text style={styles.orgTitle}>{session.activeOrganization.name}</Text>
      <Text style={styles.muted}>
        {session.user.fullName} · {session.role}
      </Text>

      {error ? <Text style={styles.error}>{error}</Text> : null}

      {summary ? (
        <View style={styles.grid}>
          <View style={styles.card}>
            <Text style={styles.cardLabel}>Vehicles</Text>
            <Text style={styles.cardValue}>{summary.vehicles.total}</Text>
            <Text style={styles.cardHint}>{summary.vehicles.active} active</Text>
          </View>
          <View style={styles.card}>
            <Text style={styles.cardLabel}>Active Trips</Text>
            <Text style={styles.cardValue}>{summary.trips.inProgress}</Text>
            <Text style={styles.cardHint}>{summary.trips.delayed} delayed</Text>
          </View>
          <View style={styles.card}>
            <Text style={styles.cardLabel}>Open Alerts</Text>
            <Text style={styles.cardValue}>{summary.alerts.open}</Text>
            <Text style={styles.cardHint}>{summary.alerts.critical} critical</Text>
          </View>
          <View style={styles.card}>
            <Text style={styles.cardLabel}>Maint. Due</Text>
            <Text style={styles.cardValue}>{summary.maintenanceLast30Days.upcomingSchedulesCount}</Text>
            <Text style={styles.cardHint}>Next 14 days</Text>
          </View>
        </View>
      ) : null}

      <View style={styles.navList}>
        {[
          ['/vehicles', 'Vehicles'],
          ['/tracking', 'Live Fleet Tracking'],
          ['/trips', 'Trips & Dispatch'],
          ['/alerts', 'Alerts & Maintenance'],
          ['/settings', 'Profile & Settings'],
        ].map(([href, label]) => (
          <Link key={href} href={href as '/vehicles'} style={styles.navItem}>
            <Text style={styles.navText}>{label}</Text>
          </Link>
        ))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f8fafc' },
  content: { padding: 20, gap: 14 },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24, backgroundColor: '#f8fafc' },
  title: { fontSize: 22, fontWeight: '700', color: '#0f172a', marginBottom: 8 },
  orgTitle: { fontSize: 20, fontWeight: '700', color: '#0f172a' },
  muted: { fontSize: 13, color: '#475569' },
  error: { backgroundColor: '#fef2f2', color: '#991b1b', padding: 10, borderRadius: 8, fontSize: 13 },
  primaryBtn: { backgroundColor: '#0369a1', borderRadius: 10, paddingHorizontal: 22, paddingVertical: 12, marginTop: 16 },
  primaryBtnText: { color: '#ffffff', fontWeight: '700' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  card: {
    width: '48%',
    backgroundColor: '#ffffff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 14,
  },
  cardLabel: { fontSize: 11, fontWeight: '600', color: '#64748b', textTransform: 'uppercase' },
  cardValue: { fontSize: 24, fontWeight: '700', color: '#0f172a', marginTop: 4 },
  cardHint: { fontSize: 12, color: '#475569', marginTop: 2 },
  navList: { gap: 10, marginTop: 6 },
  navItem: {
    backgroundColor: '#ffffff',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 15,
  },
  navText: { fontSize: 15, fontWeight: '600', color: '#0f172a' },
});
