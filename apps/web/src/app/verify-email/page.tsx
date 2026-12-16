'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Truck } from 'lucide-react';
import { Button, ErrorBanner, SuccessBanner } from '@/components/ui/DesignSystem';
import { ApiClientError, apiRequest } from '@/lib/api-client';

export default function VerifyEmailPage() {
  const [token, setToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await apiRequest<{ verified: boolean }>('/auth/email/verify/confirm', {
        method: 'POST',
        body: { token: token.trim() },
      });
      setToken('');
      setNotice('Email address verified successfully. You may now sign in.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Invalid or expired verification token.');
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
        <h1 className="mt-4 text-xl font-bold text-slate-900">Verify your email</h1>
        <p className="mt-1 text-sm text-slate-600">
          Enter the single-use email verification token issued to your account.
        </p>

        <form onSubmit={handleConfirm} className="mt-6 space-y-4">
          {error ? <ErrorBanner message={error} /> : null}
          {notice ? <SuccessBanner message={notice} /> : null}

          <div>
            <label htmlFor="verify-token" className="block text-xs font-semibold text-slate-700">
              Verification Token
            </label>
            <input
              id="verify-token"
              type="password"
              autoComplete="off"
              required
              minLength={16}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-600 focus:outline-none"
            />
          </div>

          <Button type="submit" disabled={submitting}>
            {submitting ? 'Verifying...' : 'Confirm Email Verification'}
          </Button>
        </form>

        <p className="mt-6 text-center text-xs text-slate-600">
          <Link href="/login" className="font-semibold text-sky-700 hover:underline">
            Return to Sign In
          </Link>
        </p>
      </div>
    </div>
  );
}
