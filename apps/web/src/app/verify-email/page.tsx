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
    <div className="flex min-h-screen items-center justify-center bg-[#f5f4f3] px-4 py-12">
      <div className="w-full max-w-md rounded-3xl border border-[#e5e2dd] bg-white p-8 shadow-sm">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#111111] text-white">
            <Truck className="h-5 w-5 text-red-500" />
          </div>
          <span className="font-cal-sans text-lg tracking-tight text-[#111111]">FleetOS</span>
        </div>
        <h1 className="font-cal-sans mt-4 text-2xl text-[#111111]">Verify your email</h1>
        <p className="mt-1 text-sm text-stone-600">
          Enter the single-use email verification token issued to your account.
        </p>

        <form onSubmit={handleConfirm} className="mt-6 space-y-4">
          {error ? <ErrorBanner message={error} /> : null}
          {notice ? <SuccessBanner message={notice} /> : null}

          <div>
            <label htmlFor="verify-token" className="block text-xs font-semibold text-stone-700">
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
              className="mt-1 w-full rounded-xl border border-[#dcd7d0] bg-[#faf9f7] px-3.5 py-2.5 text-sm text-[#111111] focus:border-[#111111] focus:bg-white focus:outline-none"
            />
          </div>

          <Button type="submit" disabled={submitting} className="w-full py-2.5">
            {submitting ? 'Verifying...' : 'Confirm Email Verification'}
          </Button>
        </form>

        <p className="mt-6 text-center text-xs text-stone-600">
          <Link href="/login" className="font-semibold text-red-600 hover:underline">
            Return to Sign In
          </Link>
        </p>
      </div>
    </div>
  );
}
