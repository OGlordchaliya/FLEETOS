'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Truck } from 'lucide-react';
import { Button, ErrorBanner, InfoBanner } from '@/components/ui/DesignSystem';
import { ApiClientError } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';

export default function LoginPage() {
  const router = useRouter();
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [mfaPrompt, setMfaPrompt] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const outcome = await login({
        email,
        password,
        ...(mfaPrompt && totpCode ? { totpCode } : {}),
      });
      if (outcome.status === 'MFA_REQUIRED') {
        setMfaPrompt(true);
      } else {
        router.push('/');
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 px-4 py-12">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <div className="flex items-center gap-2.5 text-sky-700">
          <Truck className="h-6 w-6" />
          <span className="text-lg font-bold tracking-tight text-slate-900">FleetOS</span>
        </div>
        <h1 className="mt-4 text-xl font-bold text-slate-900">Sign in to your organization</h1>
        <p className="mt-1 text-sm text-slate-600">
          Enter your credentials to access authorized fleet operations.
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          {error ? <ErrorBanner message={error} /> : null}
          {mfaPrompt ? (
            <InfoBanner message="Multi-factor authentication is enabled on your account. Enter your 6-digit authenticator code." />
          ) : null}

          <div>
            <label className="block text-xs font-semibold text-slate-700">Work Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-600 focus:outline-none"
              placeholder="manager@company.com"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700">Password</label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-600 focus:outline-none"
            />
          </div>

          {mfaPrompt ? (
            <div>
              <label className="block text-xs font-semibold text-slate-700">
                Authenticator Code (6 digits)
              </label>
              <input
                type="text"
                inputMode="numeric"
                pattern="\d{6}"
                required
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tracking-widest focus:border-sky-600 focus:outline-none"
                placeholder="123456"
              />
            </div>
          ) : null}

          <Button type="submit" disabled={submitting}>
            {submitting ? 'Signing in...' : 'Sign In'}
          </Button>
        </form>

        <div className="mt-4 flex items-center justify-between text-xs text-slate-600">
          <Link href="/reset-password" className="font-medium text-sky-700 hover:underline">
            Forgot password?
          </Link>
          <Link href="/verify-email" className="font-medium text-slate-600 hover:underline">
            Verify email
          </Link>
        </div>

        <p className="mt-4 text-center text-xs text-slate-600">
          New organization?{' '}
          <Link href="/register" className="font-semibold text-sky-700 hover:underline">
            Create FleetOS workspace
          </Link>
        </p>
      </div>
    </div>
  );
}
