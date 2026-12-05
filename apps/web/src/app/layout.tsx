import type { Metadata } from 'next';
import { AppShell } from '@/components/ui/AppShell';
import { AuthProvider } from '@/lib/auth-context';
import './globals.css';

export const metadata: Metadata = {
  title: 'FleetOS | Commercial Fleet Management Platform',
  description: 'Multi-tenant fleet operations, live GPS telemetry, and maintenance intelligence.',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="antialiased">
        <AuthProvider>
          <AppShell>{children}</AppShell>
        </AuthProvider>
      </body>
    </html>
  );
}
