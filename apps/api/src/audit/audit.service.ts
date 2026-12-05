import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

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
]);

export interface AuditLogInput {
  organizationId: string | null;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
  userAgent?: string | null;
}

function sanitizeMetadata(input?: Record<string, unknown>): Prisma.InputJsonValue | undefined {
  if (!input) return undefined;
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (REDACTED_KEYS.has(key.toLowerCase())) {
      clean[key] = '[REDACTED]';
    } else if (value !== undefined) {
      clean[key] = value;
    }
  }
  return clean as Prisma.InputJsonValue;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditLogInput, tx?: Prisma.TransactionClient): Promise<void> {
    const data = {
      organizationId: entry.organizationId,
      actorUserId: entry.actorUserId,
      action: entry.action,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId ?? null,
      metadataJson: sanitizeMetadata(entry.metadata),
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
          return;
        }
        await tx.auditLog.create({ data });
        return;
      }

      if (entry.organizationId) {
        await this.prisma.runInTenantTransaction(entry.organizationId, async (tenantTx) => {
          await tenantTx.auditLog.create({ data });
        });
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
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Failed to persist audit log (${entry.action}): ${msg}`);
    }
  }
}
