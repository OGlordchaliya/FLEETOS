import { HttpException, HttpStatus, Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../queues/redis.service';

export const DEFAULT_AI_USER_MONTHLY_LIMIT = 100;
export const DEFAULT_AI_ORG_MONTHLY_LIMIT = 1_000;

@Injectable()
export class AiQuotaService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly redisService?: RedisService,
  ) {}

  private getCurrentPeriod(now = new Date()): string {
    return now.toISOString().slice(0, 7);
  }

  async assertWithinQuota(organizationId: string, userId: string): Promise<void> {
    const userLimit = Math.max(1, Number(process.env.AI_MAX_QUERIES_PER_USER_MONTHLY ?? DEFAULT_AI_USER_MONTHLY_LIMIT));
    const orgLimit = Math.max(1, Number(process.env.AI_MAX_QUERIES_PER_ORG_MONTHLY ?? DEFAULT_AI_ORG_MONTHLY_LIMIT));
    const period = this.getCurrentPeriod();

    // Distributed Redis counter fast-path when available
    const redis = this.redisService?.getOrCreateSharedClient?.();
    if (redis) {
      try {
        const orgKey = `ai:quota:${organizationId}:${period}`;
        const userKey = `ai:quota:${organizationId}:${userId}:${period}`;
        const [orgCount, userCount] = await Promise.all([redis.incr(orgKey), redis.incr(userKey)]);
        if (orgCount === 1) await redis.expire(orgKey, 35 * 86400);
        if (userCount === 1) await redis.expire(userKey, 35 * 86400);
        if (orgCount > orgLimit) {
          throw new HttpException('Organization monthly AI query quota exceeded.', HttpStatus.TOO_MANY_REQUESTS);
        }
        if (userCount > userLimit) {
          throw new HttpException('User monthly AI query quota exceeded.', HttpStatus.TOO_MANY_REQUESTS);
        }
        return;
      } catch (err) {
        if (err instanceof HttpException) throw err;
        // Fallback cleanly to DB ledger when Redis is unavailable
      }
    }

    const aiUsage = await this.prisma.runInTenantTransaction(organizationId, async (tx) => {
      if (!('aiUsageRecord' in tx) || !tx.aiUsageRecord) {
        return { orgCount: 0, userCount: 0 };
      }
      const [orgCount, userCount] = await Promise.all([
        tx.aiUsageRecord.count({ where: { organizationId, periodMonth: period } }),
        tx.aiUsageRecord.count({ where: { organizationId, userId, periodMonth: period } }),
      ]);
      return { orgCount, userCount };
    });

    if (aiUsage.orgCount >= orgLimit) {
      throw new HttpException('Organization monthly AI query quota exceeded.', HttpStatus.TOO_MANY_REQUESTS);
    }
    if (aiUsage.userCount >= userLimit) {
      throw new HttpException('User monthly AI query quota exceeded.', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  async recordUsage(
    organizationId: string,
    userId: string,
    provider: string,
    toolName: string | null,
    tokensUsed: number,
  ): Promise<void> {
    const periodMonth = this.getCurrentPeriod();
    await this.prisma.runInTenantTransaction(organizationId, async (tx) => {
      if (!('aiUsageRecord' in tx) || !tx.aiUsageRecord) return;
      await tx.aiUsageRecord.create({
        data: {
          organizationId,
          userId,
          periodMonth,
          provider,
          toolName,
          tokensUsed: Math.max(0, Math.trunc(tokensUsed)),
        },
      });
    });
  }
}
