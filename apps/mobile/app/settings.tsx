import React from 'react';
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useMobileAuth } from '../src/lib/mobile-auth-context';

export default function MobileSettingsScreen() {
  const router = useRouter();
  const { session, logout } = useMobileAuth();

  if (!session) return null;

  return (
    <View style={styles.container}>
      <View style={styles.card}>
        <Text style={styles.name}>{session.user.fullName}</Text>
        <Text style={styles.meta}>{session.user.email}</Text>
        <Text style={styles.meta}>Organization: {session.activeOrganization.name}</Text>
        <Text style={styles.meta}>Role: {session.role}</Text>
        <Text style={styles.meta}>MFA: {session.user.mfaEnabled ? 'Enabled' : 'Disabled'}</Text>
      </View>

      <Pressable
        style={styles.logoutBtn}
        onPress={() => {
          void logout().then(() => router.replace('/login'));
        }}
      >
        <Text style={styles.logoutText}>Sign Out</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f8fafc', padding: 16, gap: 16 },
  card: { backgroundColor: '#ffffff', borderRadius: 12, padding: 16, borderWidth: 1, borderColor: '#e2e8f0', gap: 6 },
  name: { fontSize: 18, fontWeight: '700', color: '#0f172a' },
  meta: { fontSize: 13, color: '#475569' },
  logoutBtn: { backgroundColor: '#dc2626', borderRadius: 10, padding: 14, alignItems: 'center' },
  logoutText: { color: '#ffffff', fontWeight: '700', fontSize: 15 },
});
