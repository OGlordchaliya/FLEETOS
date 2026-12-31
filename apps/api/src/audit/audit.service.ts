import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { AuditOutboxStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { sanitizeConnectionErrorMessage } from '../queues/queue.config';

const REDACTED_KEYS = new Set([
  'password',
  'passwordhash',
  'secret',
  'token',
  'accesstoken',
  'refreshtoken',
  'authorization',
  'mfasecretencrypted',
  'credentialsencrypted',
  'totpcode',
  'webhooksecret',
  'webhooksecrethash',
  'apikey',
  'apitoken',
  'authtoken',
  'bearertoken',
  'sessiontoken',
  'privatekey',
  'clientsecret',
  'encryptionkey',
  'connectionstring',
  'databaseurl',
  'redisurl',
]);

export interface AuditLogInput {
  organizationId: string | null;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  idempotencyKey?: string | null;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface AuditReliabilityReport {
  status: 'healthy' | 'degraded';
  totalSucceeded: number;
  totalFailures: number;
  consecutiveFailures: number;
  queuedToOutboxCount: number;
  outboxDeliveredCount: number;
  lastFailureAt: string | null;
  lastError: string | null;
}

export interface DurableAuditResult {
  persisted: 'audit_log' | 'deduplicated' | 'outbox' | 'failed';
  idempotencyKey: string;
  attempts: number;
  error?: string;
}

function scrubCredentialUris(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:)([^@\s/]+)@/gi, '$1***@');
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 8) {
    return '[TRUNCATED_DEPTH]';
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'string') {
    return scrubCredentialUris(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      if (REDACTED_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export function sanitizeAuditMetadata(
  input?: Record<string, unknown>,
): Prisma.InputJsonValue | undefined {
  if (!input) return undefined;
  return sanitizeValue(input, 0) as Prisma.InputJsonValue;
}

export function buildAuditIdempotencyKey(entry: {
  organizationId: string | null;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  metadata?: Record<string, unknown>;
  bucketWindowMs?: number;
}): string {
  const bucketMs = entry.bucketWindowMs ?? 5_000;
  const bucket = Math.floor(Date.now() / bucketMs);
  const stablePayload = JSON.stringify({
    organizationId: entry.organizationId,
    actorUserId: entry.actorUserId,
    action: entry.action,
    resourceType: entry.resourceType,
    resourceId: entry.resourceId ?? null,
    operation: entry.metadata?.operation ?? null,
    vehicleId: entry.metadata?.vehicleId ?? null,
    driverId: entry.metadata?.driverId ?? null,
    targetStatus: entry.metadata?.targetStatus ?? null,
    errorType: entry.metadata?.errorType ?? null,
    reason: entry.metadata?.reason ?? null,
    bucket,
  });
  const digest = createHash('sha256').update(stablePayload).digest('hex').slice(0, 32);
  return `audit:${entry.action}:${digest}`;
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  if (code === 'P2002' || code === '23505') return true;
  const msg = (error as { message?: unknown }).message;
  return typeof msg === 'string' && /unique constraint|duplicate key/i.test(msg);
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);
  private totalSucceeded = 0;
  private totalFailures = 0;
  private consecutiveFailures = 0;
  private queuedToOutboxCount = 0;
  private outboxDeliveredCount = 0;
  private lastFailureAt: string | null = null;
  private lastError: string | null = null;

  constructor(private readonly prisma: PrismaService) {}

  getReliabilityStatus(): AuditReliabilityReport {
    return {
      status: this.consecutiveFailures > 0 ? 'degraded' : 'healthy',
      totalSucceeded: this.totalSucceeded,
      totalFailures: this.totalFailures,
      consecutiveFailures: this.consecutiveFailures,
      queuedToOutboxCount: this.queuedToOutboxCount,
      outboxDeliveredCount: this.outboxDeliveredCount,
      lastFailureAt: this.lastFailureAt,
      lastError: this.lastError,
    };
  }

  private recordSuccessMetric(): void {
    this.totalSucceeded += 1;
    this.consecutiveFailures = 0;
  }

  private recordFailureMetric(error: unknown): string {
    const sanitized = sanitizeConnectionErrorMessage(error);
    this.totalFailures += 1;
    this.consecutiveFailures += 1;
    this.lastFailureAt = new Date().toISOString();
    this.lastError = sanitized;
    return sanitized;
  }

  async record(entry: AuditLogInput, tx?: Prisma.TransactionClient): Promise<void> {
    const metadataJson = sanitizeAuditMetadata(entry.metadata);
    const data = {
      organizationId: entry.organizationId,
      actorUserId: entry.actorUserId,
      action: entry.action,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId ?? null,
      ...(entry.idempotencyKey ? { idempotencyKey: entry.idempotencyKey } : {}),
      metadataJson,
      ipAddress: entry.ipAddress ?? null,
      userAgent: entry.userAgent ?? null,
    };

    try {
      if (tx) {
        if (entry.organizationId === null) {
          await this.prisma.insertSystemAuditLog(
            {
              actorUserId: data.actorUserId,
              action: data.action,
              resourceType: data.resourceType,
              resourceId: data.resourceId,
              metadataJson: data.metadataJson,
              ipAddress: data.ipAddress,
              userAgent: data.userAgent,
            },
            tx,
          );
          this.recordSuccessMetric();
          return;
        }
        await tx.auditLog.create({ data });
        this.recordSuccessMetric();
        return;
      }

      if (entry.organizationId) {
        await this.prisma.runInTenantTransaction(entry.organizationId, async (tenantTx) => {
          await tenantTx.auditLog.create({ data });
        });
        this.recordSuccessMetric();
        return;
      }

      await this.prisma.insertSystemAuditLog({
        actorUserId: data.actorUserId,
        action: data.action,
        resourceType: data.resourceType,
        resourceId: data.resourceId,
        metadataJson: data.metadataJson,
        ipAddress: data.ipAddress,
        userAgent: data.userAgent,
      });
      this.recordSuccessMetric();
    } catch (error) {
      if (entry.idempotencyKey && isUniqueConstraintError(error)) {
        this.recordSuccessMetric();
        return;
      }
      const msg = this.recordFailureMetric(error);
      this.logger.error(`Failed to persist audit log (${entry.action}): ${msg}`);
    }
  }

  /**
   * Reliable audit persistence for failed dispatch or critical security events:
   * - Recursively redacts sensitive keys/URIs from metadata.
   * - Enforces idempotencyKey to guarantee zero duplicate audit rows on retry.
   * - Retries transient direct audit_logs writes with backoff.
   * - Falls back cleanly into PostgreSQL tenant-isolated `audit_outbox` on failure.
   * - Updates observable health metrics and logs structured errors (never silent catch).
   */
  async recordDurableEvent(
    entry: AuditLogInput,
    options?: {
      maxAttempts?: number;
      retryDelayMs?: number;
      throwOnTotalFailure?: boolean;
    },
  ): Promise<DurableAuditResult> {
    const maxAttempts = Math.min(Math.max(options?.maxAttempts ?? 3, 1), 5);
    const retryDelayMs = Math.max(options?.retryDelayMs ?? 15, 0);
    const idempotencyKey =
      entry.idempotencyKey?.trim() ||
      buildAuditIdempotencyKey({
        organizationId: entry.organizationId,
        actorUserId: entry.actorUserId,
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId,
        metadata: entry.metadata,
      });

    const sanitizedMetadata = sanitizeAuditMetadata({
      ...(entry.metadata ?? {}),
      idempotencyKey,
    });

    const directData = {
      organizationId: entry.organizationId,
      actorUserId: entry.actorUserId,
      action: entry.action,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId ?? null,
      idempotencyKey,
      metadataJson: sanitizedMetadata,
      ipAddress: entry.ipAddress ?? null,
      userAgent: entry.userAgent ?? null,
    };

    let lastDirectErr: unknown = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        if (!entry.organizationId) {
          await this.prisma.insertSystemAuditLog({
            actorUserId: directData.actorUserId,
            action: directData.action,
            resourceType: directData.resourceType,
            resourceId: directData.resourceId,
            metadataJson: directData.metadataJson,
            ipAddress: directData.ipAddress,
            userAgent: directData.userAgent,
          });
          this.recordSuccessMetric();
          return { persisted: 'audit_log', idempotencyKey, attempts: attempt };
        }

        let wasDeduplicated = false;
        await this.prisma.runInTenantTransaction(entry.organizationId, async (tx) => {
          if (typeof tx.auditLog?.findFirst === 'function') {
            const existing = await tx.auditLog.findFirst({
              where: {
                organizationId: entry.organizationId,
                idempotencyKey,
              },
              select: { id: true },
            });
            if (existing) {
              wasDeduplicated = true;
              return;
            }
          }
          await tx.auditLog.create({ data: directData });
        });

        this.recordSuccessMetric();
        return {
          persisted: wasDeduplicated ? 'deduplicated' : 'audit_log',
          idempotencyKey,
          attempts: attempt,
        };
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          this.recordSuccessMetric();
          return { persisted: 'deduplicated', idempotencyKey, attempts: attempt };
        }
        lastDirectErr = err;
        if (attempt < maxAttempts && retryDelayMs > 0) {
          await new Promise((r) => setTimeout(r, retryDelayMs * attempt));
        }
      }
    }

    const sanitizedMsg = this.recordFailureMetric(lastDirectErr);
    this.logger.error(
      `Audit persistence failed after ${maxAttempts} attempt(s) for org=${entry.organizationId ?? 'system'} action=${entry.action} key=${idempotencyKey}: ${sanitizedMsg}`,
    );

    if (entry.organizationId) {
      try {
        await this.prisma.runInTenantTransaction(entry.organizationId, async (tx) => {
          if (typeof tx.auditOutbox?.upsert === 'function') {
            await tx.auditOutbox.upsert({
              where: {
                organizationId_idempotencyKey: {
                  organizationId: entry.organizationId!,
                  idempotencyKey,
                },
              },
              create: {
                organizationId: entry.organizationId!,
                actorUserId: entry.actorUserId,
                action: entry.action,
                resourceType: entry.resourceType,
                resourceId: entry.resourceId ?? null,
                idempotencyKey,
                metadataJson: sanitizedMetadata,
                ipAddress: entry.ipAddress ?? null,
                userAgent: entry.userAgent ?? null,
                status: AuditOutboxStatus.PENDING,
                attempts: 1,
                lastError: sanitizedMsg,
                nextRetryAt: new Date(Date.now() + 30_000),
              },
              update: {
                attempts: { increment: 1 },
                lastError: sanitizedMsg,
                nextRetryAt: new Date(Date.now() + 30_000),
              },
            });
          } else {
            throw new Error('auditOutbox repository unavailable on transaction client');
          }
        });
        this.queuedToOutboxCount += 1;
        return {
          persisted: 'outbox',
          idempotencyKey,
          attempts: maxAttempts,
          error: sanitizedMsg,
        };
      } catch (outboxErr) {
        const outboxMsg = this.recordFailureMetric(outboxErr);
        this.logger.error(
          `CRITICAL: Failed both direct audit_logs write and durable audit_outbox fallback for org=${entry.organizationId} action=${entry.action} key=${idempotencyKey}: ${outboxMsg}`,
        );
        if (options?.throwOnTotalFailure) {
          throw outboxErr;
        }
        return {
          persisted: 'failed',
          idempotencyKey,
          attempts: maxAttempts,
          error: outboxMsg,
        };
      }
    }

    if (options?.throwOnTotalFailure) {
      throw lastDirectErr instanceof Error ? lastDirectErr : new Error(sanitizedMsg);
    }
    return {
      persisted: 'failed',
      idempotencyKey,
      attempts: maxAttempts,
      error: sanitizedMsg,
    };
  }

  /**
   * Drains pending outbox audit rows for one tenant inside an isolated FORCE RLS transaction,
   * preserving idempotency and tracking delivery status cleanly.
   */
  async drainOutboxForOrganization(
    organizationId: string,
    limit = 100,
  ): Promise<{ delivered: number; failed: number; deduplicated: number }> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 200);
    const now = new Date();
    let delivered = 0;
    let failed = 0;
    let deduplicated = 0;

    await this.prisma.runInTenantTransaction(organizationId, async (tx) => {
      if (typeof tx.auditOutbox?.findMany !== 'function') {
        return;
      }
      const pending = await tx.auditOutbox.findMany({
        where: {
          organizationId,
          status: AuditOutboxStatus.PENDING,
          nextRetryAt: { lte: now },
        },
        orderBy: { createdAt: 'asc' },
        take: safeLimit,
      });

      for (const row of pending) {
        try {
          const existing =
            typeof tx.auditLog?.findFirst === 'function'
              ? await tx.auditLog.findFirst({
                  where: { organizationId, idempotencyKey: row.idempotencyKey },
                  select: { id: true },
                })
              : null;

          if (!existing) {
            await tx.auditLog.create({
              data: {
                organizationId,
                actorUserId: row.actorUserId,
                action: row.action,
                resourceType: row.resourceType,
                resourceId: row.resourceId,
                idempotencyKey: row.idempotencyKey,
                metadataJson: row.metadataJson ?? Prisma.JsonNull,
                ipAddress: row.ipAddress,
                userAgent: row.userAgent,
              },
            });
            delivered += 1;
            this.outboxDeliveredCount += 1;
          } else {
            deduplicated += 1;
          }

          await tx.auditOutbox.update({
            where: { id: row.id },
            data: {
              status: AuditOutboxStatus.DELIVERED,
              deliveredAt: new Date(),
              lastError: null,
            },
          });
          this.recordSuccessMetric();
        } catch (err) {
          if (isUniqueConstraintError(err)) {
            await tx.auditOutbox.update({
              where: { id: row.id },
              data: { status: AuditOutboxStatus.DELIVERED, deliveredAt: new Date(), lastError: null },
            });
            deduplicated += 1;
            this.recordSuccessMetric();
            continue;
          }
          const msg = this.recordFailureMetric(err);
          const nextAttempt = row.attempts + 1;
          const terminal = nextAttempt >= 10;
          await tx.auditOutbox.update({
            where: { id: row.id },
            data: {
              attempts: nextAttempt,
              lastError: msg,
              status: terminal ? AuditOutboxStatus.FAILED : AuditOutboxStatus.PENDING,
              nextRetryAt: new Date(Date.now() + Math.min(3600_000, 30_000 * nextAttempt)),
            },
          });
          failed += 1;
        }
      }
    });

    return { delivered, failed, deduplicated };
  }
}
