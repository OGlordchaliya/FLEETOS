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
  Inbox,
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
  Upload,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { FLEETOS_NAVIGATION } from '@/lib/navigation';
import { ClipDiv } from './ClipDiv';
import { Button, LoadingState, StatusBadge } from './DesignSystem';

const ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  overview: LayoutDashboard,
  inbox: Inbox,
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
  imports: Upload,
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
      <div className="flex min-h-screen items-center justify-center bg-[#f5f4f3]">
        <LoadingState label="Restoring FleetOS secure session..." />
      </div>
    );
  }

  if (!session) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f5f4f3] px-4 py-10">
        <div className="grid w-full max-w-5xl items-center gap-8 rounded-3xl border border-[#e5e2dd] bg-white p-6 shadow-sm sm:p-10 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <ClipDiv
              imgSrc="/skiperv1/common/img_p11.png"
              imgAlt="FleetOS autonomous convoy command showcase"
              className="lg:w-full"
              overlayClassName="bg-gradient-to-t from-black/75 via-black/30 to-black/15"
              contentClassName="flex h-full flex-col items-start justify-end p-6 text-left sm:p-8"
              priority
            >
              <span className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-black/50 px-3 py-1 text-[11px] font-semibold tracking-wider text-white uppercase backdrop-blur-sm">
                <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
                Live Telemetry &amp; RLS SaaS
              </span>
              <p className="font-cal-sans mt-3 text-2xl text-white sm:text-3xl">
                Precision Convoy Visibility.{' '}
                <span className="text-red-500">Zero Blind Spots.</span>
              </p>
            </ClipDiv>
          </div>

          <div className="text-center lg:col-span-5 lg:text-left">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#111111] text-white lg:mx-0">
              <Truck className="h-6 w-6 text-red-500" />
            </div>
            <h1 className="font-cal-sans mt-5 text-2xl text-[#111111]">Sign in to FleetOS</h1>
            <p className="mt-2 text-sm text-stone-600">
              Multi-tenant fleet operations, live GPS telemetry, and compliance intelligence require
              an authenticated organization session.
            </p>
            <div className="mt-6 flex flex-col gap-2.5 sm:flex-row lg:justify-start sm:justify-center">
              <Button onClick={() => router.push('/login')}>Sign In</Button>
              <Button variant="secondary" onClick={() => router.push('/register')}>
                Create Organization
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const sidebarContent = (
    <div className="flex h-full flex-col border-r border-white/10 bg-[#111111] text-stone-100">
      <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
        <Link href="/" className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-white text-[#111111]">
            <Truck className="h-4 w-4 text-red-500" />
          </div>
          <div>
            <div className="flex items-center gap-1.5">
              <span className="font-cal-sans text-base tracking-tight text-white">FleetOS</span>
              <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
            </div>
            <span className="block text-[10px] font-medium tracking-[0.16em] text-stone-400 uppercase">
              Enterprise SaaS
            </span>
          </div>
        </Link>
        <button
          type="button"
          className="rounded-md p-1 text-stone-400 hover:text-white lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-label="Close navigation menu"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="border-b border-white/10 px-4 py-3">
        <label className="flex items-center gap-2 rounded-xl border border-white/10 bg-[#1c1c1e] px-2.5 py-2 text-xs text-stone-300 focus-within:border-red-500">
          <Search className="h-3.5 w-3.5 text-stone-400" />
          <input
            type="search"
            value={globalSearch}
            onChange={(e) => setGlobalSearch(e.target.value)}
            placeholder="Filter navigation..."
            className="w-full bg-transparent text-xs text-white placeholder-stone-400 focus:outline-none"
          />
        </label>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-3" aria-label="Main navigation">
        {visibleNav.map((item) => {
          const Icon = ICON_MAP[item.id] ?? Activity;
          const active = pathname === item.href;
          return (
            <Link
              key={item.id}
              href={item.href}
              onClick={() => setMobileMenuOpen(false)}
              className={`flex items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-sm font-medium transition-colors duration-200 ${
                active
                  ? 'bg-[#f5f4f3] font-semibold text-[#111111]'
                  : 'text-stone-300 hover:bg-white/10 hover:text-white'
              }`}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-red-500' : ''}`} />
                <span className="truncate">{item.label}</span>
              </span>
              {active ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-red-500" /> : null}
            </Link>
          );
        })}
      </nav>

      <div className="border-t border-white/10 bg-[#161618] p-4 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate font-medium text-stone-200">{session.user.fullName}</span>
          <StatusBadge label={session.role} tone="danger" />
        </div>
        <p className="mt-1 truncate text-stone-400">{session.user.email}</p>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-[#f5f4f3]">
      {/* Desktop sidebar */}
      <aside className="hidden w-64 shrink-0 lg:block">{sidebarContent}</aside>

      {/* Mobile drawer */}
      {mobileMenuOpen ? (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="w-64 shrink-0">{sidebarContent}</div>
          <div
            className="flex-1 bg-black/50 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-[#e5e2dd] bg-[#f5f4f3]/90 px-4 py-3 backdrop-blur-md sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-xl border border-[#dcd7d0] bg-white p-2 text-[#111111] hover:bg-stone-50 lg:hidden"
              aria-label="Open navigation menu"
            >
              <Menu className="h-4 w-4" />
            </button>

            <div className="flex items-center gap-2 rounded-xl border border-[#e5e2dd] bg-white px-3 py-1.5">
              <Building2 className="h-4 w-4 text-red-500" />
              {session.memberships.length > 1 ? (
                <select
                  aria-label="Switch active organization"
                  value={session.activeOrganization.id}
                  onChange={(e) => void switchOrganization(e.target.value)}
                  className="bg-transparent text-xs font-semibold text-[#111111] focus:outline-none"
                >
                  {session.memberships.map((m) => (
                    <option key={m.organizationId} value={m.organizationId}>
                      {m.organizationName} ({m.role})
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-sm font-semibold text-[#111111]">
                  {session.activeOrganization.name}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <Link
              href="/alerts"
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#dcd7d0] bg-white px-3 py-1.5 text-xs font-medium text-[#111111] transition hover:border-red-300 hover:bg-red-50"
            >
              <Bell className="h-3.5 w-3.5 text-red-500" />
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
