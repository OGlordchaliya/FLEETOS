'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Truck } from 'lucide-react';
import { ClipDiv } from '@/components/ui/ClipDiv';
import { Button, ErrorBanner } from '@/components/ui/DesignSystem';
import { ApiClientError } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';

export default function RegisterPage() {
  const router = useRouter();
  const { register } = useAuth();
  const [fullName, setFullName] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [timezone, setTimezone] = useState('UTC');
  const [currency, setCurrency] = useState('USD');
  const [distanceUnit, setDistanceUnit] = useState<'KM' | 'MI'>('KM');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    try {
      const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (detected) setTimezone(detected);
    } catch {
      // Keep default UTC if browser Intl timezone lookup is unavailable
    }
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await register({
        fullName,
        organizationName,
        email,
        password,
        timezone: timezone.trim() || 'UTC',
        currency: currency.trim().toUpperCase() || 'USD',
        distanceUnit,
      });
      router.push('/');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to register organization.');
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
            imgAlt="FleetOS multi-tenant organization workspace showcase"
            className="lg:w-full"
            overlayClassName="bg-gradient-to-t from-black/80 via-black/30 to-black/10"
            contentClassName="flex h-full flex-col items-start justify-end p-8 text-left"
            priority
          >
            <span className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-black/50 px-3 py-1 text-[11px] font-semibold tracking-wider text-white uppercase backdrop-blur-sm">
              <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
              14-Day Isolated Trial
            </span>
            <h2 className="font-cal-sans mt-3 text-3xl leading-tight text-white">
              Provision Your Dedicated Fleet{' '}
              <span className="text-red-500">In Seconds.</span>
            </h2>
            <p className="mt-2 max-w-md text-xs text-stone-200">
              Launch with PostgreSQL Row-Level Security, RBAC team governance, and guided setup—even
              before connecting GPS devices or importing fleet sheets.
            </p>
          </ClipDiv>
        </div>

        <div className="w-full rounded-3xl border border-[#e5e2dd] bg-white p-8 shadow-sm lg:col-span-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#111111] text-white">
              <Truck className="h-5 w-5 text-red-500" />
            </div>
            <span className="font-cal-sans text-lg tracking-tight text-[#111111]">FleetOS</span>
          </div>
          <h1 className="font-cal-sans mt-5 text-2xl text-[#111111]">Create your organization</h1>
          <p className="mt-1 text-sm text-stone-600">
            Starts a strictly isolated multi-tenant workspace with a 14-day Free Trial.
          </p>

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            {error ? <ErrorBanner message={error} /> : null}

            <div>
              <label
                htmlFor="reg-org-name"
                className="block text-xs font-semibold text-stone-700"
              >
                Organization Name
              </label>
              <input
                id="reg-org-name"
                type="text"
                required
                minLength={2}
                value={organizationName}
                onChange={(e) => setOrganizationName(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#dcd7d0] bg-[#faf9f7] px-3.5 py-2.5 text-sm text-[#111111] focus:border-[#111111] focus:bg-white focus:outline-none"
                placeholder="Acme Logistics Pvt Ltd"
              />
            </div>

            <div>
              <label
                htmlFor="reg-full-name"
                className="block text-xs font-semibold text-stone-700"
              >
                Your Full Name
              </label>
              <input
                id="reg-full-name"
                type="text"
                required
                minLength={2}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#dcd7d0] bg-[#faf9f7] px-3.5 py-2.5 text-sm text-[#111111] focus:border-[#111111] focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="reg-email" className="block text-xs font-semibold text-stone-700">
                Work Email
              </label>
              <input
                id="reg-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#dcd7d0] bg-[#faf9f7] px-3.5 py-2.5 text-sm text-[#111111] focus:border-[#111111] focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="reg-password" className="block text-xs font-semibold text-stone-700">
                Password (12+ chars, upper/lower/digit/symbol)
              </label>
              <input
                id="reg-password"
                type="password"
                required
                minLength={12}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#dcd7d0] bg-[#faf9f7] px-3.5 py-2.5 text-sm text-[#111111] focus:border-[#111111] focus:bg-white focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label htmlFor="reg-timezone" className="block text-[11px] font-semibold text-stone-700">
                  Timezone
                </label>
                <input
                  id="reg-timezone"
                  type="text"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#dcd7d0] bg-[#faf9f7] px-2.5 py-2 text-xs text-[#111111]"
                />
              </div>
              <div>
                <label htmlFor="reg-currency" className="block text-[11px] font-semibold text-stone-700">
                  Currency
                </label>
                <input
                  id="reg-currency"
                  type="text"
                  maxLength={3}
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                  className="mt-1 w-full rounded-xl border border-[#dcd7d0] bg-[#faf9f7] px-2.5 py-2 text-xs text-[#111111]"
                />
              </div>
              <div>
                <label htmlFor="reg-unit" className="block text-[11px] font-semibold text-stone-700">
                  Units
                </label>
                <select
                  id="reg-unit"
                  value={distanceUnit}
                  onChange={(e) => setDistanceUnit(e.target.value as 'KM' | 'MI')}
                  className="mt-1 w-full rounded-xl border border-[#dcd7d0] bg-[#faf9f7] px-2 py-2 text-xs text-[#111111]"
                >
                  <option value="KM">KM</option>
                  <option value="MI">MI</option>
                </select>
              </div>
            </div>

            <Button type="submit" disabled={submitting} className="w-full py-2.5">
              {submitting ? 'Creating workspace...' : 'Create Organization'}
            </Button>
          </form>

          <p className="mt-6 text-center text-xs text-stone-600">
            Already have an account?{' '}
            <Link href="/login" className="font-semibold text-red-600 hover:underline">
              Sign in
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
