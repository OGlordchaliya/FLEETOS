'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Truck } from 'lucide-react';
import { Button, ErrorBanner, SuccessBanner } from '@/components/ui/DesignSystem';
import { ApiClientError, apiRequest } from '@/lib/api-client';

export default function ResetPasswordPage() {
  const [email, setEmail] = useState('');
  const [token, setToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [step, setStep] = useState<'request' | 'confirm'>('request');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await apiRequest<{ accepted: boolean }>('/auth/password-reset/request', {
        method: 'POST',
        body: { email: email.trim() },
      });
      setNotice(
        'If an account exists for that email, a single-use password reset token has been generated. SMTP delivery requires SMTP_HOST configuration.',
      );
      setStep('confirm');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to request password reset.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await apiRequest<{ reset: boolean }>('/auth/password-reset/confirm', {
        method: 'POST',
        body: { token: token.trim(), newPassword },
      });
      setToken('');
      setNewPassword('');
      setNotice('Password reset complete. All prior sessions have been revoked. You can now sign in.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Invalid or expired reset token.');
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
        <h1 className="font-cal-sans mt-4 text-2xl text-[#111111]">Reset your password</h1>
        <p className="mt-1 text-sm text-stone-600">
          Request a single-use reset token or complete reset with an issued token.
        </p>

        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={() => setStep('request')}
            className={`flex-1 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
              step === 'request'
                ? 'border-[#111111] bg-[#111111] text-white'
                : 'border-[#e5e2dd] bg-[#faf9f7] text-stone-600 hover:bg-white'
            }`}
          >
            1. Request Token
          </button>
          <button
            type="button"
            onClick={() => setStep('confirm')}
            className={`flex-1 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
              step === 'confirm'
                ? 'border-[#111111] bg-[#111111] text-white'
                : 'border-[#e5e2dd] bg-[#faf9f7] text-stone-600 hover:bg-white'
            }`}
          >
            2. Set New Password
          </button>
        </div>

        <div className="mt-5 space-y-4">
          {error ? <ErrorBanner message={error} /> : null}
          {notice ? <SuccessBanner message={notice} /> : null}

          {step === 'request' ? (
            <form onSubmit={handleRequest} className="space-y-4">
              <div>
                <label htmlFor="reset-email" className="block text-xs font-semibold text-stone-700">
                  Work Email
                </label>
                <input
                  id="reset-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#dcd7d0] bg-[#faf9f7] px-3.5 py-2.5 text-sm text-[#111111] focus:border-[#111111] focus:bg-white focus:outline-none"
                  placeholder="manager@company.com"
                />
              </div>
              <Button type="submit" disabled={submitting} className="w-full py-2.5">
                {submitting ? 'Submitting...' : 'Request Reset Token'}
              </Button>
            </form>
          ) : (
            <form onSubmit={handleConfirm} className="space-y-4">
              <div>
                <label htmlFor="reset-token" className="block text-xs font-semibold text-stone-700">
                  Single-Use Reset Token
                </label>
                <input
                  id="reset-token"
                  type="password"
                  autoComplete="off"
                  required
                  minLength={16}
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#dcd7d0] bg-[#faf9f7] px-3.5 py-2.5 text-sm text-[#111111] focus:border-[#111111] focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="reset-new-password"
                  className="block text-xs font-semibold text-stone-700"
                >
                  New Password (min 12 characters)
                </label>
                <input
                  id="reset-new-password"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={12}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#dcd7d0] bg-[#faf9f7] px-3.5 py-2.5 text-sm text-[#111111] focus:border-[#111111] focus:bg-white focus:outline-none"
                />
              </div>
              <Button type="submit" disabled={submitting} className="w-full py-2.5">
                {submitting ? 'Updating...' : 'Reset Password'}
              </Button>
            </form>
          )}
        </div>

        <p className="mt-6 text-center text-xs text-stone-600">
          <Link href="/login" className="font-semibold text-red-600 hover:underline">
            Return to Sign In
          </Link>
        </p>
      </div>
    </div>
  );
}
