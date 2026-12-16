import { Injectable } from '@nestjs/common';
import { AlertPriority as PrismaAlertPriority } from '@prisma/client';
import { AlertPriority, type AuthContext } from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';

export interface NotificationPreferenceView {
  inAppEnabled: boolean;
  emailEnabled: boolean;
  pushEnabled: boolean;
  minPriority: AlertPriority;
  updatedAt: string | null;
}

const PRIORITY_RANK: Record<AlertPriority, number> = {
  [AlertPriority.LOW]: 1,
  [AlertPriority.MEDIUM]: 2,
  [AlertPriority.HIGH]: 3,
  [AlertPriority.CRITICAL]: 4,
};

/**
 * Pure policy check used by alert/email/push dispatchers to honor stored user minimum priority thresholds.
 */
export function meetsMinimumPriority(alertPriority: AlertPriority, minPriority: AlertPriority): boolean {
  return (PRIORITY_RANK[alertPriority] ?? 0) >= (PRIORITY_RANK[minPriority] ?? 0);
}

@Injectable()
export class NotificationPreferencesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async getPreferences(auth: AuthContext): Promise<NotificationPreferenceView> {
    const row = await this.prisma.runInTenantTransaction(auth.organizationId, (tx) =>
      tx.notificationPreference.findUnique({
        where: {
          organizationId_userId: {
            organizationId: auth.organizationId,
            userId: auth.userId,
          },
        },
      }),
    );

    if (!row) {
      return {
        inAppEnabled: true,
        emailEnabled: true,
        pushEnabled: false,
        minPriority: AlertPriority.MEDIUM,
        updatedAt: null,
      };
    }

    return {
      inAppEnabled: row.inAppEnabled,
      emailEnabled: row.emailEnabled,
      pushEnabled: row.pushEnabled,
      minPriority: row.minPriority as unknown as AlertPriority,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async updatePreferences(
    auth: AuthContext,
    input: {
      inAppEnabled: boolean;
      emailEnabled: boolean;
      pushEnabled: boolean;
      minPriority: AlertPriority;
    },
  ): Promise<NotificationPreferenceView> {
    const saved = await this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const row = await tx.notificationPreference.upsert({
        where: {
          organizationId_userId: {
            organizationId: auth.organizationId,
            userId: auth.userId,
          },
        },
        update: {
          inAppEnabled: input.inAppEnabled,
          emailEnabled: input.emailEnabled,
          pushEnabled: input.pushEnabled,
          minPriority: input.minPriority as unknown as PrismaAlertPriority,
        },
        create: {
          organizationId: auth.organizationId,
          userId: auth.userId,
          inAppEnabled: input.inAppEnabled,
          emailEnabled: input.emailEnabled,
          pushEnabled: input.pushEnabled,
          minPriority: input.minPriority as unknown as PrismaAlertPriority,
        },
      });
      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'NOTIFICATION_PREFERENCES_UPDATED',
          resourceType: 'NotificationPreference',
          resourceId: row.id,
          metadata: {
            inAppEnabled: input.inAppEnabled,
            emailEnabled: input.emailEnabled,
            pushEnabled: input.pushEnabled,
            minPriority: input.minPriority,
          },
        },
        tx,
      );
      return row;
    });

    return {
      inAppEnabled: saved.inAppEnabled,
      emailEnabled: saved.emailEnabled,
      pushEnabled: saved.pushEnabled,
      minPriority: saved.minPriority as unknown as AlertPriority,
      updatedAt: saved.updatedAt.toISOString(),
    };
  }
}
