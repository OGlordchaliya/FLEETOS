'use client';

import React from 'react';
import { AlertCircle, CheckCircle2, Info, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 border-b border-[#e5e2dd] pb-5 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <div className="mb-1.5 flex items-center gap-2 text-[11px] font-semibold tracking-[0.16em] text-stone-500 uppercase">
          <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500" />
          <span>FleetOS Telemetry Workspace</span>
        </div>
        <h1 className="font-cal-sans text-2xl tracking-tight text-[#111111] sm:text-3xl">
          {title}
        </h1>
        {description ? <p className="mt-1 text-sm text-stone-600">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function Panel({
  title,
  subtitle,
  rightAction,
  children,
  className,
}: {
  title?: string;
  subtitle?: string;
  rightAction?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        'rounded-2xl border border-[#e5e2dd] bg-white shadow-[0_1px_2px_rgba(17,17,17,0.04)] transition-shadow duration-300 hover:shadow-[0_8px_24px_rgba(17,17,17,0.05)]',
        className,
      )}
    >
      {title || rightAction ? (
        <div className="flex items-center justify-between border-b border-[#f0ede9] px-5 py-4">
          <div>
            {title ? <h2 className="text-sm font-semibold text-[#111111]">{title}</h2> : null}
            {subtitle ? <p className="mt-0.5 text-xs text-stone-500">{subtitle}</p> : null}
          </div>
          {rightAction ? <div>{rightAction}</div> : null}
        </div>
      ) : null}
      <div className="p-5">{children}</div>
    </section>
  );
}

export function KpiCard({
  label,
  value,
  hint,
  tone = 'neutral',
}: {
  label: string;
  value: string | number;
  hint?: string;
  tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'info';
}) {
  const accentMap = {
    neutral: 'border-l-stone-400',
    success: 'border-l-emerald-500',
    warning: 'border-l-amber-500',
    danger: 'border-l-red-500',
    info: 'border-l-[#111111]',
  };

  return (
    <div
      className={`rounded-2xl border border-[#e5e2dd] border-l-4 ${accentMap[tone]} bg-white p-4 shadow-[0_1px_2px_rgba(17,17,17,0.04)]`}
    >
      <p className="text-[11px] font-semibold tracking-wider text-stone-500 uppercase">{label}</p>
      <p className="font-cal-sans mt-2 text-2xl text-[#111111] tabular-nums">{value}</p>
      {hint ? <p className="mt-1 text-xs text-stone-500">{hint}</p> : null}
    </div>
  );
}

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

const BADGE_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-stone-100 text-stone-700 border-stone-200',
  success: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  warning: 'bg-amber-50 text-amber-800 border-amber-200',
  danger: 'bg-red-50 text-red-700 border-red-200',
  info: 'bg-[#111111] text-white border-[#111111]',
};

export function inferStatusTone(status: string): BadgeTone {
  const s = status.toUpperCase();
  if (['ACTIVE', 'ONLINE', 'COMPLETED', 'READY', 'AVAILABLE', 'RESOLVED'].includes(s)) {
    return 'success';
  }
  if (['MOVING', 'IN_PROGRESS', 'ASSIGNED', 'INFO', 'DATABASE_RECORD'].includes(s)) {
    return 'info';
  }
  if (['STALE', 'DELAYED', 'MAINTENANCE', 'MEDIUM', 'SIMULATED', 'ESTIMATE', 'TRIALING'].includes(s)) {
    return 'warning';
  }
  if (['OFFLINE', 'CRITICAL', 'HIGH', 'OPEN', 'SUSPENDED', 'CANCELLED'].includes(s)) {
    return 'danger';
  }
  return 'neutral';
}

export function StatusBadge({ label, tone }: { label: string; tone?: BadgeTone }) {
  const resolvedTone = tone ?? inferStatusTone(label);
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${BADGE_CLASSES[resolvedTone]}`}
    >
      {label}
    </span>
  );
}

export function ErrorBanner({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
    >
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
      <span>{message}</span>
    </div>
  );
}

export function SuccessBanner({ message }: { message: string }) {
  return (
    <div
      role="status"
      className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
    >
      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
      <span>{message}</span>
    </div>
  );
}

export function InfoBanner({ message }: { message: string }) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-[#dcd7d0] bg-[#faf9f7] px-4 py-3 text-sm text-[#111111]">
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-red-500" />
      <span>{message}</span>
    </div>
  );
}

export function LoadingState({ label = 'Loading fleet data...' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2.5 py-12 text-sm text-stone-600">
      <Loader2 className="h-5 w-5 animate-spin text-red-500" />
      <span>{label}</span>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-dashed border-[#d6d1ca] bg-[#faf9f7] px-6 py-10 text-center">
      <h3 className="text-sm font-semibold text-[#111111]">{title}</h3>
      <p className="mx-auto mt-1 max-w-md text-xs text-stone-600">{description}</p>
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}

export function Button({
  variant = 'primary',
  type = 'button',
  disabled,
  onClick,
  className,
  children,
}: {
  variant?: 'primary' | 'secondary' | 'danger';
  type?: 'button' | 'submit';
  disabled?: boolean;
  onClick?: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  const styles = {
    primary: 'bg-[#111111] text-white hover:bg-red-500 focus-visible:ring-red-500',
    secondary:
      'border border-[#dcd7d0] bg-white text-[#111111] hover:bg-[#f5f4f3] focus-visible:ring-stone-400',
    danger: 'bg-red-600 text-white hover:bg-red-700 focus-visible:ring-red-600',
  };

  return (
    <button
      type={type}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'inline-flex items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-sm font-medium transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50',
        styles[variant],
        className,
      )}
    >
      {children}
    </button>
  );
}
