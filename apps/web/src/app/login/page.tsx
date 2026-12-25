'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ShieldCheck, Truck } from 'lucide-react';
import { ClipDiv } from '@/components/ui/ClipDiv';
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
    <div className="flex min-h-screen items-center justify-center bg-[#f5f4f3] px-4 py-10">
      <div className="grid w-full max-w-5xl items-center gap-8 lg:grid-cols-12">
        <div className="hidden lg:col-span-7 lg:block">
          <ClipDiv
            imgSrc="/skiperv1/common/img_p11.png"
            imgAlt="FleetOS real-time commercial logistics telemetry showcase"
            className="lg:w-full"
            overlayClassName="bg-gradient-to-t from-black/80 via-black/30 to-black/10"
            contentClassName="flex h-full flex-col items-start justify-end p-8 text-left"
            priority
          >
            <span className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-black/50 px-3 py-1 text-[11px] font-semibold tracking-wider text-white uppercase backdrop-blur-sm">
              <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
              PostGIS Spatial Intelligence
            </span>
            <h2 className="font-cal-sans mt-3 text-3xl leading-tight text-white">
              Multi-Tenant Fleet Command{' '}
              <span className="text-red-500">Built for Scale.</span>
            </h2>
            <p className="mt-2 max-w-md text-xs text-stone-200">
              Hardware GPS ingestion, PostgreSQL Force-RLS isolation, and live route dispatch in
              one unified studio workspace.
            </p>
          </ClipDiv>
        </div>

        <div className="w-full rounded-3xl border border-[#e5e2dd] bg-white p-8 shadow-sm lg:col-span-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#111111] text-white">
                <Truck className="h-5 w-5 text-red-500" />
              </div>
              <span className="font-cal-sans text-lg tracking-tight text-[#111111]">FleetOS</span>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full border border-[#e5e2dd] bg-[#f5f4f3] px-2.5 py-0.5 text-[11px] font-medium text-stone-600">
              <ShieldCheck className="h-3.5 w-3.5 text-red-500" />
              RLS Isolated
            </span>
          </div>

          <h1 className="font-cal-sans mt-5 text-2xl text-[#111111]">
            Sign in to your organization
          </h1>
          <p className="mt-1 text-sm text-stone-600">
            Enter your credentials to access authorized fleet operations.
          </p>

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            {error ? <ErrorBanner message={error} /> : null}
            {mfaPrompt ? (
              <InfoBanner message="Multi-factor authentication is enabled on your account. Enter your 6-digit authenticator code." />
            ) : null}

            <div>
              <label htmlFor="login-email" className="block text-xs font-semibold text-stone-700">
                Work Email
              </label>
              <input
                id="login-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#dcd7d0] bg-[#faf9f7] px-3.5 py-2.5 text-sm text-[#111111] focus:border-[#111111] focus:bg-white focus:outline-none"
                placeholder="manager@company.com"
              />
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="block text-xs font-semibold text-stone-700"
              >
                Password
              </label>
              <input
                id="login-password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#dcd7d0] bg-[#faf9f7] px-3.5 py-2.5 text-sm text-[#111111] focus:border-[#111111] focus:bg-white focus:outline-none"
              />
            </div>

            {mfaPrompt ? (
              <div>
                <label
                  htmlFor="login-totp"
                  className="block text-xs font-semibold text-stone-700"
                >
                  Authenticator Code (6 digits)
                </label>
                <input
                  id="login-totp"
                  type="text"
                  inputMode="numeric"
                  pattern="\d{6}"
                  required
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#dcd7d0] bg-[#faf9f7] px-3.5 py-2.5 text-sm tracking-widest text-[#111111] focus:border-[#111111] focus:bg-white focus:outline-none"
                  placeholder="123456"
                />
              </div>
            ) : null}

            <Button type="submit" disabled={submitting} className="w-full py-2.5">
              {submitting ? 'Signing in...' : 'Sign In'}
            </Button>
          </form>

          <div className="mt-5 flex items-center justify-between text-xs text-stone-600">
            <Link href="/reset-password" className="font-medium text-red-600 hover:underline">
              Forgot password?
            </Link>
            <Link href="/verify-email" className="font-medium text-stone-600 hover:underline">
              Verify email
            </Link>
          </div>

          <p className="mt-4 text-center text-xs text-stone-600">
            New organization?{' '}
            <Link href="/register" className="font-semibold text-[#111111] hover:text-red-500">
              Create FleetOS workspace
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
