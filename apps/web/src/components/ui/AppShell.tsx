'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Activity,
  Bell,
  Bot,
  Building2,
  ClipboardList,
  FileBarChart2,
  FileText,
  Fuel,
  LayoutDashboard,
  LogOut,
  Map as MapIcon,
  MapPin,
  Menu,
  Navigation,
  PlugZap,
  Route,
  Search,
  Settings,
  Shield,
  Truck,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { FLEETOS_NAVIGATION } from '@/lib/navigation';
import { Button, LoadingState, StatusBadge } from './DesignSystem';

const ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  overview: LayoutDashboard,
  'live-tracking': MapPin,
  vehicles: Truck,
  drivers: Users,
  trips: Navigation,
  routes: Route,
  geofencing: MapIcon,
  fuel: Fuel,
  maintenance: Wrench,
  alerts: Bell,
  reports: ClipboardList,
  analytics: FileBarChart2,
  documents: FileText,
  users: Shield,
  integrations: PlugZap,
  'ai-assistant': Bot,
  settings: Settings,
};

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { session, loading, hasPermission, logout, switchOrganization } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [globalSearch, setGlobalSearch] = useState('');

  const visibleNav = useMemo(() => {
    const query = globalSearch.trim().toLowerCase();
    return FLEETOS_NAVIGATION.filter((item) => {
      if (item.superAdminOnly && session?.user.isPlatformSuperAdmin !== true) {
        return false;
      }
      if (item.requiredPermission && !hasPermission(item.requiredPermission)) {
        return false;
      }
      if (!query) return true;
      return item.label.toLowerCase().includes(query);
    });
  }, [globalSearch, hasPermission, session?.user.isPlatformSuperAdmin]);

  if (
    pathname === '/login' ||
    pathname === '/register' ||
    pathname === '/reset-password' ||
    pathname === '/verify-email'
  ) {
    return <>{children}</>;
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <LoadingState label="Restoring FleetOS secure session..." />
      </div>
    );
  }

  if (!session) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-sky-50 text-sky-700">
            <Truck className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-xl font-bold text-slate-900">Sign in to FleetOS</h1>
          <p className="mt-2 text-sm text-slate-600">
            Multi-tenant fleet operations, live GPS telemetry, and compliance intelligence require
            an authenticated organization session.
          </p>
          <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:justify-center">
            <Button onClick={() => router.push('/login')}>Sign In</Button>
            <Button variant="secondary" onClick={() => router.push('/register')}>
              Create Organization
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const sidebarContent = (
    <div className="flex h-full flex-col bg-slate-900 text-slate-100">
      <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
        <Link href="/" className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-600 text-white">
            <Truck className="h-4 w-4" />
          </div>
          <div>
            <span className="text-base font-bold tracking-tight text-white">FleetOS</span>
            <span className="block text-[10px] font-medium tracking-wider text-sky-400 uppercase">
              Enterprise SaaS
            </span>
          </div>
        </Link>
        <button
          type="button"
          className="rounded-md p-1 text-slate-400 hover:text-white lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-label="Close navigation menu"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="border-b border-slate-800 px-4 py-3">
        <label className="flex items-center gap-2 rounded-lg bg-slate-800/80 px-2.5 py-1.5 text-xs text-slate-300">
          <Search className="h-3.5 w-3.5 text-slate-400" />
          <input
            type="search"
            value={globalSearch}
            onChange={(e) => setGlobalSearch(e.target.value)}
            placeholder="Filter navigation..."
            className="w-full bg-transparent text-xs text-white placeholder-slate-400 focus:outline-none"
          />
        </label>
      </div>

      <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 py-3" aria-label="Main navigation">
        {visibleNav.map((item) => {
          const Icon = ICON_MAP[item.id] ?? Activity;
          const active = pathname === item.href;
          return (
            <Link
              key={item.id}
              href={item.href}
              onClick={() => setMobileMenuOpen(false)}
              className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
                active
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="truncate">{item.label}</span>
            </Link>
          );
        })}
      </nav>

      <div className="border-t border-slate-800 p-4 text-xs">
        <div className="flex items-center justify-between">
          <span className="font-medium text-slate-300 truncate">{session.user.fullName}</span>
          <StatusBadge label={session.role} tone="info" />
        </div>
        <p className="mt-1 truncate text-slate-400">{session.user.email}</p>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50">
      {/* Desktop sidebar */}
      <aside className="hidden w-64 shrink-0 lg:block">{sidebarContent}</aside>

      {/* Mobile drawer */}
      {mobileMenuOpen ? (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="w-64 shrink-0">{sidebarContent}</div>
          <div
            className="flex-1 bg-slate-900/50"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-50 lg:hidden"
              aria-label="Open navigation menu"
            >
              <Menu className="h-4 w-4" />
            </button>

            <div className="flex items-center gap-2">
              <Building2 className="h-4 w-4 text-sky-700" />
              {session.memberships.length > 1 ? (
                <select
                  aria-label="Switch active organization"
                  value={session.activeOrganization.id}
                  onChange={(e) => void switchOrganization(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-800"
                >
                  {session.memberships.map((m) => (
                    <option key={m.organizationId} value={m.organizationId}>
                      {m.organizationName} ({m.role})
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-sm font-semibold text-slate-800">
                  {session.activeOrganization.name}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-3">
            <Link
              href="/alerts"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Bell className="h-3.5 w-3.5 text-amber-600" />
              <span className="hidden sm:inline">Alerts</span>
            </Link>

            <Button
              variant="secondary"
              onClick={() => {
                void logout().then(() => router.push('/login'));
              }}
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sign Out</span>
            </Button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8">{children}</main>
      </div>
    </div>
  );
}
