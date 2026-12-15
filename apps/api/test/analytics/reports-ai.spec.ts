import { BadRequestException, ForbiddenException, ParseUUIDPipe } from '@nestjs/common';
import { AuthContext, PermissionCode, ReportType, Role } from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { AiAssistantService } from '../../src/ai/ai-assistant.service';
import { AuditService } from '../../src/audit/audit.service';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import {
  escapeCsvCell,
  formatReportAsCsv,
  MAX_REPORT_RANGE_DAYS,
  ReportsService,
} from '../../src/reports/reports.service';

describe('Reports CSV Security & AI Fleet Assistant RBAC', () => {
  it('neutralizes CSV spreadsheet formula injection payloads', () => {
    expect(escapeCsvCell('=CMD("calc")')).toBe('"\'=CMD(""calc"")"');
    expect(escapeCsvCell('+1+1')).toBe("'+1+1");
    expect(escapeCsvCell('-2+3')).toBe("'-2+3");
    expect(escapeCsvCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");

    const csv = formatReportAsCsv({
      reportType: ReportType.TRIP_HISTORY,
      title: 'Test',
      generatedAt: '2026-12-05T00:00:00Z',
      dateRange: { from: '2026-11-05T00:00:00Z', to: '2026-12-05T00:00:00Z' },
      columns: ['origin', 'notes'],
      rows: [{ origin: 'Mumbai, Hub', notes: '=HYPERLINK("http://evil")' }],
      summary: {},
      containsSimulatedData: false,
      containsEstimatedData: false,
    });

    expect(csv).toContain('"Mumbai, Hub"');
    expect(csv).toContain("'=HYPERLINK(");
  });

  it('AI Assistant enforces RBAC per queried domain and requests clarification when ambiguous', async () => {
    const entitlementService = {
      getEntitlements: vi.fn().mockResolvedValue({
        limits: { aiAssistantEnabled: true },
      }),
    } as unknown as EntitlementService;

    const prisma = {
      runInTenantTransaction: vi.fn((_o: string, fn: (t: unknown) => Promise<unknown>) =>
        fn({
          vehicle: {
            findMany: vi.fn().mockResolvedValue([
              { id: 'v1', registrationNumber: 'MH-12-001', name: 'Truck 1' },
            ]),
          },
        }),
      ),
    } as unknown as PrismaService;

    const aiService = new AiAssistantService(
      prisma,
      entitlementService,
      { record: vi.fn().mockResolvedValue(undefined) } as unknown as AuditService,
    );

    const dispatcherAuth: AuthContext = {
      userId: 'u-1',
      sessionId: 's-1',
      organizationId: '11111111-1111-1111-1111-111111111111',
      email: 'disp@acme.com',
      role: Role.DISPATCHER,
      permissions: [PermissionCode.AI_QUERY, PermissionCode.VEHICLES_READ],
      isPlatformSuperAdmin: false,
    };

    const ok = await aiService.answerQuery(dispatcherAuth, 'Which vehicles are currently inactive?');
    expect(ok.intent).toBe('INACTIVE_VEHICLES');
    expect(ok.dataSource).toBe('DATABASE_RECORD');
    expect(ok.answer).toContain('MH-12-001');

    // Dispatcher lacks FUEL_READ -> must be blocked from querying fuel expenses!
    await expect(
      aiService.answerQuery(dispatcherAuth, 'Compare fuel expenses between two months'),
    ).rejects.toThrow(ForbiddenException);

    const ambiguous = await aiService.answerQuery(dispatcherAuth, 'Tell me something useful');
    expect(ambiguous.requiresClarification).toBe(true);
    expect(ambiguous.dataSource).toBe('CLARIFICATION_REQUIRED');
  });

  it('rejects inverted or oversized report date ranges and invalid vehicleId UUIDs', async () => {
    const runInTenantTransaction = vi.fn();
    const service = new ReportsService(
      { runInTenantTransaction } as unknown as PrismaService,
      { record: vi.fn() } as unknown as AuditService,
    );
    const auth: AuthContext = {
      userId: 'u-1',
      sessionId: 's-1',
      organizationId: '11111111-1111-4111-8111-111111111111',
      email: 'ops@acme.com',
      role: Role.ORG_ADMIN,
      permissions: [PermissionCode.REPORTS_READ],
      isPlatformSuperAdmin: false,
    };

    await expect(
      service.generateReport(auth, ReportType.FLEET_UTILIZATION, {
        from: '2026-12-10T00:00:00.000Z',
        to: '2026-12-01T00:00:00.000Z',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.generateReport(auth, ReportType.FLEET_UTILIZATION, {
        from: '2024-01-01T00:00:00.000Z',
        to: '2026-12-01T00:00:00.000Z',
      }),
    ).rejects.toThrow(`${MAX_REPORT_RANGE_DAYS} days`);
    expect(runInTenantTransaction).not.toHaveBeenCalled();

    const pipe = new ParseUUIDPipe({ optional: true });
    await expect(pipe.transform('not-a-uuid', { type: 'query', data: 'vehicleId' })).rejects.toThrow(
      BadRequestException,
    );
    expect(
      await pipe.transform(undefined as unknown as string, { type: 'query', data: 'vehicleId' }),
    ).toBeUndefined();
  });
});
