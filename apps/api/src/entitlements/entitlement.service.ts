import { ForbiddenException, Injectable } from '@nestjs/common';
import { DataOrigin, MembershipStatus, PlanTier, Prisma, SubscriptionStatus, VehicleStatus } from '@prisma/client';
import { PlanTier as SharedPlanTier, SubscriptionEntitlementsView } from '@fleetos/shared-types';
import { PrismaService } from '../prisma/prisma.service';

export interface PlanLimitsConfig {
  maxVehicles: number;
  maxUsers: number;
  maxGpsDevices: number;
  telemetryRetentionDays: number;
  advancedAnalyticsEnabled: boolean;
  apiAccessEnabled: boolean;
  aiAssistantEnabled: boolean;
}

export const PLAN_LIMITS_TABLE: Record<PlanTier, PlanLimitsConfig> = {
  [PlanTier.FREE_TRIAL]: {
    maxVehicles: 10,
    maxUsers: 5,
    maxGpsDevices: 10,
    telemetryRetentionDays: 30,
    advancedAnalyticsEnabled: false,
    apiAccessEnabled: false,
    aiAssistantEnabled: true,
  },
  [PlanTier.STARTER]: {
    maxVehicles: 25,
    maxUsers: 15,
    maxGpsDevices: 25,
    telemetryRetentionDays: 90,
    advancedAnalyticsEnabled: false,
    apiAccessEnabled: false,
    aiAssistantEnabled: true,
  },
  [PlanTier.PROFESSIONAL]: {
    maxVehicles: 150,
    maxUsers: 75,
    maxGpsDevices: 150,
    telemetryRetentionDays: 365,
    advancedAnalyticsEnabled: true,
    apiAccessEnabled: true,
    aiAssistantEnabled: true,
  },
  [PlanTier.ENTERPRISE]: {
    maxVehicles: 5000,
    maxUsers: 1000,
    maxGpsDevices: 5000,
    telemetryRetentionDays: 1095,
    advancedAnalyticsEnabled: true,
    apiAccessEnabled: true,
    aiAssistantEnabled: true,
  },
};

@Injectable()
export class EntitlementService {
  constructor(private readonly prisma: PrismaService) {}

  async createDefaultTrialSubscription(
    organizationId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const client = tx ?? this.prisma;
    const defaults = PLAN_LIMITS_TABLE[PlanTier.FREE_TRIAL];
    await client.subscription.create({
      data: {
        organizationId,
        planTier: PlanTier.FREE_TRIAL,
        status: SubscriptionStatus.TRIALING,
        trialEndsAt: new Date(Date.now() + 14 * 86400 * 1000),
        ...defaults,
      },
    });
  }

  async getEntitlements(organizationId: string): Promise<SubscriptionEntitlementsView> {
    return this.prisma.runInTenantTransaction(organizationId, async (tx) => {
      const [subscription, vehicles, users] = await Promise.all([
        tx.subscription.findUnique({ where: { organizationId } }),
        tx.vehicle.count({
          where: {
            organizationId,
            status: { not: VehicleStatus.ARCHIVED },
            dataOrigin: { not: DataOrigin.DEMONSTRATION },
          },
        }),
        tx.organizationMembership.count({
          where: { organizationId, status: MembershipStatus.ACTIVE },
        }),
      ]);

      const tier = subscription?.planTier ?? PlanTier.FREE_TRIAL;
      const fallback = PLAN_LIMITS_TABLE[tier];

      return {
        planTier: tier as unknown as SharedPlanTier,
        status: subscription?.status ?? SubscriptionStatus.TRIALING,
        trialEndsAt: subscription?.trialEndsAt?.toISOString() ?? null,
        limits: {
          maxVehicles: subscription?.maxVehicles ?? fallback.maxVehicles,
          maxUsers: subscription?.maxUsers ?? fallback.maxUsers,
          maxGpsDevices: subscription?.maxGpsDevices ?? fallback.maxGpsDevices,
          telemetryRetentionDays:
            subscription?.telemetryRetentionDays ?? fallback.telemetryRetentionDays,
          advancedAnalyticsEnabled:
            subscription?.advancedAnalyticsEnabled ?? fallback.advancedAnalyticsEnabled,
          apiAccessEnabled: subscription?.apiAccessEnabled ?? fallback.apiAccessEnabled,
          aiAssistantEnabled: subscription?.aiAssistantEnabled ?? fallback.aiAssistantEnabled,
        },
        usage: {
          vehicles,
          users,
        },
      };
    });
  }

  private assertSubscriptionActive(
    subscription: { status: SubscriptionStatus; trialEndsAt: Date | null } | null,
    now = new Date(),
  ): void {
    if (!subscription) return;
    if (
      subscription.status === SubscriptionStatus.PAST_DUE ||
      subscription.status === SubscriptionStatus.CANCELLED
    ) {
      throw new ForbiddenException(
        `Organization subscription is ${subscription.status}. Reactivate your plan to add resources.`,
      );
    }
    if (
      subscription.status === SubscriptionStatus.TRIALING &&
      subscription.trialEndsAt !== null &&
      subscription.trialEndsAt <= now
    ) {
      throw new ForbiddenException(
        'Organization free trial has expired. Upgrade your plan to add more resources.',
      );
    }
  }

  async assertSubscriptionActiveByOrgId(
    organizationId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const client = tx ?? this.prisma;
    const subscription = await client.subscription.findUnique({ where: { organizationId } });
    this.assertSubscriptionActive(subscription);
  }

  async assertVehicleCapacityForBatch(
    organizationId: string,
    additionalCount: number,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const client = tx ?? this.prisma;
    const [subscription, currentCount] = await Promise.all([
      client.subscription.findUnique({ where: { organizationId } }),
      client.vehicle.count({
        where: {
          organizationId,
          status: { not: VehicleStatus.ARCHIVED },
          dataOrigin: { not: DataOrigin.DEMONSTRATION },
        },
      }),
    ]);
    this.assertSubscriptionActive(subscription);

    const maxVehicles =
      subscription?.maxVehicles ?? PLAN_LIMITS_TABLE[PlanTier.FREE_TRIAL].maxVehicles;
    if (currentCount + additionalCount > maxVehicles) {
      throw new ForbiddenException(
        `Import batch of ${additionalCount} vehicle(s) exceeds subscription limit (${currentCount}/${maxVehicles}). Upgrade your plan or reduce batch size.`,
      );
    }
  }

  async assertVehicleQuota(organizationId: string, tx?: Prisma.TransactionClient): Promise<void> {
    return this.assertVehicleCapacityForBatch(organizationId, 1, tx);
  }

  async assertUserQuota(organizationId: string, tx?: Prisma.TransactionClient): Promise<void> {
    const client = tx ?? this.prisma;
    const [subscription, activeMembers, pendingInvites] = await Promise.all([
      client.subscription.findUnique({ where: { organizationId } }),
      client.organizationMembership.count({
        where: { organizationId, status: MembershipStatus.ACTIVE },
      }),
      client.organizationInvitation.count({
        where: { organizationId, acceptedAt: null, expiresAt: { gt: new Date() } },
      }),
    ]);
    this.assertSubscriptionActive(subscription);

    const maxUsers = subscription?.maxUsers ?? PLAN_LIMITS_TABLE[PlanTier.FREE_TRIAL].maxUsers;
    if (activeMembers + pendingInvites >= maxUsers) {
      throw new ForbiddenException(
        `Subscription user limit reached (${activeMembers + pendingInvites}/${maxUsers}). Upgrade your plan to invite more users.`,
      );
    }
  }

  async assertGpsDeviceQuota(organizationId: string, tx?: Prisma.TransactionClient): Promise<void> {
    const client = tx ?? this.prisma;
    const [subscription, currentCount] = await Promise.all([
      client.subscription.findUnique({ where: { organizationId } }),
      client.gpsDevice.count({
        where: {
          organizationId,
          dataOrigin: { not: DataOrigin.DEMONSTRATION },
        },
      }),
    ]);
    this.assertSubscriptionActive(subscription);

    const maxDevices =
      subscription?.maxGpsDevices ?? PLAN_LIMITS_TABLE[PlanTier.FREE_TRIAL].maxGpsDevices;
    if (currentCount >= maxDevices) {
      throw new ForbiddenException(
        `Subscription GPS device limit reached (${currentCount}/${maxDevices}). Upgrade your plan to register more devices.`,
      );
    }
  }
}
