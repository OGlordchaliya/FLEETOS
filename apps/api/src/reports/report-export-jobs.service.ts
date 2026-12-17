import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma, ReportExportStatus as PrismaReportExportStatus } from '@prisma/client';
import {
  type AuthContext,
  ReportExportStatus,
  type ReportExportJobView,
  ReportType,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { ObjectStorageService } from '../documents/object-storage.service';
import { PrismaService } from '../prisma/prisma.service';
import { renderReportAsPdf } from './pdf-renderer';
import { formatReportAsCsv, type ReportFilterOptions, ReportsService } from './reports.service';

const EXPORT_TTL_HOURS = 24;

function mapJobView(row: {
  id: string;
  reportType: string;
  format: string;
  status: PrismaReportExportStatus;
  rowCount: number | null;
  sizeBytes: number | null;
  errorMessage: string | null;
  expiresAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
}): ReportExportJobView {
  return {
    id: row.id,
    reportType: row.reportType as ReportType,
    format: row.format === 'PDF' ? 'PDF' : 'CSV',
    status: row.status as unknown as ReportExportStatus,
    rowCount: row.rowCount,
    sizeBytes: row.sizeBytes,
    errorMessage: row.errorMessage,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class ReportExportJobsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reportsService: ReportsService,
    private readonly auditService: AuditService,
    @Optional() private readonly objectStorage?: ObjectStorageService,
  ) {}

  async createJob(
    auth: AuthContext,
    reportType: ReportType,
    format: 'CSV' | 'PDF',
    filters: ReportFilterOptions,
  ): Promise<ReportExportJobView> {
    if (format !== 'CSV' && format !== 'PDF') {
      throw new BadRequestException('Export format must be CSV or PDF.');
    }
    // Fail honestly before creating a job record if private artifact storage is unconfigured (AUDIT-NEW-08).
    if (!this.objectStorage?.isConfigured()) {
      throw new ServiceUnavailableException(
        'Export artifact storage (S3/MinIO) is not configured; use direct /stream.csv or /export.pdf endpoints.',
      );
    }

    const jobId = randomUUID();
    const created = await this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const row = await tx.reportExportJob.create({
        data: {
          id: jobId,
          organizationId: auth.organizationId,
          requestedById: auth.userId,
          reportType,
          format,
          status: PrismaReportExportStatus.PENDING,
          filtersJson: filters as unknown as Prisma.InputJsonValue,
        },
      });
      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'REPORT_EXPORT_JOB_CREATED',
          resourceType: 'ReportExportJob',
          resourceId: row.id,
          metadata: { reportType, format },
        },
        tx,
      );
      return row;
    });

    return this.executeJob(auth, created.id, reportType, format, filters);
  }

  private async executeJob(
    auth: AuthContext,
    jobId: string,
    reportType: ReportType,
    format: 'CSV' | 'PDF',
    filters: ReportFilterOptions,
  ): Promise<ReportExportJobView> {
    // Transition PENDING -> PROCESSING atomically so cancelled jobs never overwrite status or leak S3 objects (AUDIT-NEW-08).
    const claimed = await this.prisma.runInTenantTransaction(auth.organizationId, (tx) =>
      tx.reportExportJob.updateMany({
        where: {
          id: jobId,
          organizationId: auth.organizationId,
          status: PrismaReportExportStatus.PENDING,
        },
        data: { status: PrismaReportExportStatus.PROCESSING },
      }),
    );
    if (claimed.count !== 1) {
      return this.getJob(auth, jobId);
    }

    try {
      const report = await this.reportsService.generateReport(auth, reportType, filters);
      const buffer =
        format === 'PDF'
          ? renderReportAsPdf(report)
          : Buffer.from(formatReportAsCsv(report), 'utf8');

      // Re-check cancellation before uploading artifact to private storage.
      const preUpload = await this.prisma.runInTenantTransaction(auth.organizationId, (tx) =>
        tx.reportExportJob.findFirst({
          where: { id: jobId, organizationId: auth.organizationId },
          select: { status: true },
        }),
      );
      if (preUpload?.status === PrismaReportExportStatus.CANCELLED) {
        return this.getJob(auth, jobId);
      }

      const ext = format === 'PDF' ? 'pdf' : 'csv';
      const mime = format === 'PDF' ? 'application/pdf' : 'text/csv; charset=utf-8';
      const stored = await this.objectStorage!.putObject(
        auth.organizationId,
        `org/${auth.organizationId}/exports/${jobId}.${ext}`,
        buffer,
        mime,
      );

      const now = new Date();
      const updated = await this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
        const finalized = await tx.reportExportJob.updateMany({
          where: {
            id: jobId,
            organizationId: auth.organizationId,
            status: PrismaReportExportStatus.PROCESSING,
          },
          data: {
            status: PrismaReportExportStatus.COMPLETED,
            storageBucket: stored.bucket,
            storageKey: stored.storageKey,
            rowCount: report.rows.length,
            sizeBytes: buffer.byteLength,
            completedAt: now,
            expiresAt: new Date(now.getTime() + EXPORT_TTL_HOURS * 3600 * 1000),
          },
        });
        if (finalized.count !== 1) {
          return null;
        }
        return tx.reportExportJob.findFirstOrThrow({
          where: { id: jobId, organizationId: auth.organizationId },
        });
      });
      if (!updated) {
        await this.objectStorage!.deleteObject(auth.organizationId, stored.storageKey).catch(() => undefined);
        return this.getJob(auth, jobId);
      }
      return mapJobView(updated);
    } catch (err) {
      const message = err instanceof Error ? err.message.slice(0, 480) : 'Export generation failed.';
      const failed = await this.prisma.runInTenantTransaction(auth.organizationId, (tx) =>
        tx.reportExportJob.update({
          where: { id: jobId },
          data: {
            status: PrismaReportExportStatus.FAILED,
            errorMessage: message,
          },
        }),
      );
      return mapJobView(failed);
    }
  }

  /**
   * Deletes expired report export objects from S3/MinIO and clears stored key references (AUDIT-NEW-08).
   */
  async purgeExpiredArtifacts(organizationId: string, now = new Date(), limit = 100): Promise<number> {
    if (!this.objectStorage?.isConfigured()) return 0;
    const expired = await this.prisma.runInTenantTransaction(organizationId, (tx) =>
      tx.reportExportJob.findMany({
        where: {
          organizationId,
          storageKey: { not: null },
          expiresAt: { lt: now },
        },
        take: Math.min(Math.max(Math.trunc(limit), 1), 200),
        select: { id: true, storageKey: true },
      }),
    );

    let purged = 0;
    for (const row of expired) {
      if (!row.storageKey) continue;
      await this.objectStorage.deleteObject(organizationId, row.storageKey);
      await this.prisma.runInTenantTransaction(organizationId, (tx) =>
        tx.reportExportJob.update({
          where: { id: row.id },
          data: { storageKey: null, storageBucket: null },
        }),
      );
      purged += 1;
    }
    return purged;
  }

  async getJob(auth: AuthContext, jobId: string): Promise<ReportExportJobView> {
    const row = await this.prisma.runInTenantTransaction(auth.organizationId, (tx) =>
      tx.reportExportJob.findFirst({
        where: { id: jobId, organizationId: auth.organizationId },
      }),
    );
    if (!row) throw new NotFoundException('Report export job not found.');
    return mapJobView(row);
  }

  async cancelJob(auth: AuthContext, jobId: string): Promise<ReportExportJobView> {
    const updated = await this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const existing = await tx.reportExportJob.findFirst({
        where: { id: jobId, organizationId: auth.organizationId },
      });
      if (!existing) throw new NotFoundException('Report export job not found.');
      if (existing.status === PrismaReportExportStatus.COMPLETED) {
        throw new BadRequestException('Cannot cancel a completed export job.');
      }
      return tx.reportExportJob.update({
        where: { id: jobId },
        data: { status: PrismaReportExportStatus.CANCELLED },
      });
    });
    return mapJobView(updated);
  }

  async getDownloadUrl(
    auth: AuthContext,
    jobId: string,
  ): Promise<{ url: string; expiresAt: string; format: string }> {
    const row = await this.prisma.runInTenantTransaction(auth.organizationId, (tx) =>
      tx.reportExportJob.findFirst({
        where: { id: jobId, organizationId: auth.organizationId },
      }),
    );
    if (!row) throw new NotFoundException('Report export job not found.');
    if (row.status !== PrismaReportExportStatus.COMPLETED) {
      throw new BadRequestException(`Export job is not ready (status=${row.status}).`);
    }
    if (!row.storageKey || !this.objectStorage?.isConfigured()) {
      throw new ServiceUnavailableException(
        'Export artifact storage (S3/MinIO) is not configured; use direct /stream.csv or /export.pdf endpoints.',
      );
    }
    if (row.expiresAt && row.expiresAt <= new Date()) {
      throw new BadRequestException('Export artifact has expired.');
    }

    const signed = this.objectStorage.createPresignedGetUrl(
      auth.organizationId,
      row.storageKey,
      300,
    );
    return { ...signed, format: row.format };
  }
}
