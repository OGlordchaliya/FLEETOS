import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'FleetOS | Commercial Fleet Management Platform',
  description: 'Multi-tenant fleet operations, live GPS telemetry, and maintenance intelligence.',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
