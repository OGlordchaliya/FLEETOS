import React, { useState } from 'react';
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { MobileApiError } from '../src/lib/mobile-api';
import { useMobileAuth } from '../src/lib/mobile-auth-context';

export default function MobileLoginScreen() {
  const router = useRouter();
  const { login } = useMobileAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleLogin = async () => {
    setError(null);
    setSubmitting(true);
    try {
      const outcome = await login({
        email: email.trim(),
        password,
        ...(mfaRequired && totpCode ? { totpCode: totpCode.trim() } : {}),
      });
      if (outcome.status === 'MFA_REQUIRED') {
        setMfaRequired(true);
      } else {
        router.replace('/');
      }
    } catch (err) {
      setError(err instanceof MobileApiError ? err.message : 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <View style={styles.container}>
      <Text style={styles.title}>FleetOS Mobile</Text>
      <Text style={styles.subtitle}>Sign in with your organization account</Text>

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <TextInput
        style={styles.input}
        placeholder="Work Email"
        autoCapitalize="none"
        keyboardType="email-address"
        value={email}
        onChangeText={setEmail}
      />

      <TextInput
        style={styles.input}
        placeholder="Password"
        secureTextEntry
        value={password}
        onChangeText={setPassword}
      />

      {mfaRequired ? (
        <TextInput
          style={styles.input}
          placeholder="6-digit MFA code"
          keyboardType="number-pad"
          maxLength={6}
          value={totpCode}
          onChangeText={setTotpCode}
        />
      ) : null}

      <Pressable style={styles.button} disabled={submitting} onPress={() => void handleLogin()}>
        <Text style={styles.buttonText}>{submitting ? 'Signing in...' : 'Sign In'}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f8fafc', padding: 24, justifyContent: 'center' },
  title: { fontSize: 24, fontWeight: '700', color: '#0f172a' },
  subtitle: { fontSize: 14, color: '#475569', marginTop: 4, marginBottom: 20 },
  error: {
    backgroundColor: '#fef2f2',
    color: '#991b1b',
    padding: 10,
    borderRadius: 8,
    marginBottom: 12,
    fontSize: 13,
  },
  input: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
    fontSize: 15,
  },
  button: {
    backgroundColor: '#0369a1',
    borderRadius: 10,
    padding: 14,
    alignItems: 'center',
    marginTop: 4,
  },
  buttonText: { color: '#ffffff', fontWeight: '700', fontSize: 15 },
});
