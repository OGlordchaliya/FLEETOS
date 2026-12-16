import { Controller, Get, HttpCode, HttpStatus, Module, Post, Req } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { Throttle, ThrottlerModule } from '@nestjs/throttler';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';
import {
  FleetOsThrottlerGuard,
  SensitiveAuthThrottle,
} from '../../src/common/throttle/fleetos-throttler.guard';
import { RedisThrottlerStorage } from '../../src/common/throttle/redis-throttler.storage';
import { TenantRateLimitGuard } from '../../src/common/throttle/tenant-rate-limit.guard';
import { MetricsService } from '../../src/observability/metrics.service';
import { RedisService } from '../../src/queues/redis.service';

const RUN_REDIS_INTEGRATION = process.env.RUN_REDIS_INTEGRATION_TESTS === 'true';
const describeRedis = RUN_REDIS_INTEGRATION ? describe : describe.skip;

@Controller('probe')
class ThrottleProbeController {
  @Get('public')
  @Throttle({ default: { limit: 4, ttl: 1_500, blockDuration: 0 } })
  getPublic(): { ok: true } {
    return { ok: true };
  }

  @Post('auth-sensitive')
  @HttpCode(HttpStatus.OK)
  @SensitiveAuthThrottle()
  @Throttle({ default: { limit: 2, ttl: 1_500, blockDuration: 1_500 } })
  postAuth(): { ok: true } {
    return { ok: true };
  }

  @Get('tenant')
  @Throttle({ default: { limit: 50, ttl: 5_000, blockDuration: 0 } })
  getTenant(@Req() req: Request & { auth?: { organizationId: string; userId: string } }) {
    return { org: req.auth?.organizationId ?? null };
  }
}

function createProbeModule(redisUrl: string, keyPrefix: string, authOutagePolicy: 'closed' | 'local_fallback') {
  const redisService = new RedisService({
    driver: 'bullmq',
    redisUrl,
    workersEnabled: false,
    concurrency: 1,
    queuePrefix: keyPrefix,
    offlineSweeperCron: '*/2 * * * *',
    webhookReceiptReaperCron: '*/15 * * * *',
  });
  const metricsService = new MetricsService();

  @Module({
    imports: [
      ThrottlerModule.forRoot({
        throttlers: [{ name: 'default', ttl: 5_000, limit: 20 }],
        storage: new RedisThrottlerStorage(redisService, {
          keyPrefix,
          authOutagePolicy,
          metricsService,
        }),
      }),
    ],
    controllers: [ThrottleProbeController],
    providers: [
      { provide: APP_FILTER, useClass: AllExceptionsFilter },
      { provide: APP_GUARD, useClass: FleetOsThrottlerGuard },
      {
        provide: APP_GUARD,
        useValue: {
          canActivate: (ctx: { switchToHttp: () => { getRequest: () => Request & { auth?: unknown } } }) => {
            const req = ctx.switchToHttp().getRequest();
            const testUser = req.headers['x-test-auth-user'];
            const testOrg = req.headers['x-test-auth-org'];
            if (typeof testUser === 'string' && typeof testOrg === 'string') {
              req.auth = { organizationId: testOrg, userId: testUser };
            }
            return true;
          },
        },
      },
      { provide: APP_GUARD, useClass: TenantRateLimitGuard },
    ],
  })
  class ProbeModule {}

  return { ProbeModule, redisService };
}

describeRedis('M-04 Live Multi-Instance Redis Distributed Rate Limiting Integration Suite', () => {
  const prefix = `m04-ci-${randomUUID()}`;
  let redisUrl = '';
  let appA: INestApplication;
  let appB: INestApplication;
  let redisA: RedisService;
  let redisB: RedisService;
  let urlA = '';
  let urlB = '';

  beforeAll(async () => {
    redisUrl = process.env.REDIS_URL?.trim() ?? '';
    if (!redisUrl) throw new Error('REDIS_URL is required for live Redis throttling tests.');

    process.env.THROTTLE_WINDOW_MS = '2000';
    process.env.THROTTLE_USER_LIMIT_PER_MIN = '2';
    process.env.THROTTLE_TENANT_LIMIT_PER_MIN = '3';

    const modA = createProbeModule(redisUrl, prefix, 'closed');
    const modB = createProbeModule(redisUrl, prefix, 'closed');
    redisA = modA.redisService;
    redisB = modB.redisService;

    appA = await NestFactory.create(modA.ProbeModule, { logger: false, abortOnError: false });
    appB = await NestFactory.create(modB.ProbeModule, { logger: false, abortOnError: false });
    await appA.listen(0, '127.0.0.1');
    await appB.listen(0, '127.0.0.1');
    urlA = await appA.getUrl();
    urlB = await appB.getUrl();
  });

  afterAll(async () => {
    const cleaner = redisA?.getOrCreateSharedClient();
    if (cleaner) {
      if (cleaner.status === 'wait') await cleaner.connect().catch(() => undefined);
      const keys = await cleaner.keys(`${prefix}:*`).catch(() => []);
      if (keys.length > 0) await cleaner.del(...keys).catch(() => undefined);
    }
    await appA?.close();
    await appB?.close();
    await redisA?.onModuleDestroy();
    await redisB?.onModuleDestroy();
  });

  it('shares atomic Redis rate limits across two independent NestJS HTTP instances, resets after TTL, and sets non-immortal TTLs', async () => {
    // Limit = 4 shared across BOTH instances: 2 hits on A + 2 hits on B succeed, 5th hit on B returns 429
    const r1 = await fetch(`${urlA}/probe/public`);
    const r2 = await fetch(`${urlA}/probe/public`);
    const r3 = await fetch(`${urlB}/probe/public`);
    const r4 = await fetch(`${urlB}/probe/public`);
    expect([r1.status, r2.status, r3.status, r4.status]).toEqual([200, 200, 200, 200]);

    const r5 = await fetch(`${urlB}/probe/public`);
    expect(r5.status).toBe(429);
    const body5 = (await r5.json()) as { code: string; message: string };
    expect(body5.code).toBe('RATE_LIMITED');
    expect(body5.message.toLowerCase()).not.toContain('redis');

    // Every created Redis throttle key MUST have a positive TTL (zero immortal keys)
    const client = redisA.getOrCreateSharedClient()!;
    const keys = await client.keys(`${prefix}:*`);
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) {
      const pttl = await client.pttl(k);
      expect(pttl).toBeGreaterThan(0);
    }

    // Window reset after TTL expiry permits traffic again
    await new Promise((resolve) => setTimeout(resolve, 1_700));
    const afterReset = await fetch(`${urlA}/probe/public`);
    expect(afterReset.status).toBe(200);
  });

  it('blocks trailing-slash and spoofed X-Forwarded-For bypasses on sensitive auth routes across instances', async () => {
    const p1 = await fetch(`${urlA}/probe/auth-sensitive`, {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.10' },
    });
    const p2 = await fetch(`${urlB}/probe/auth-sensitive/`, {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.99' },
    });
    const p3 = await fetch(`${urlA}/probe/auth-sensitive?attempt=3`, {
      method: 'POST',
      headers: { 'x-forwarded-for': '198.51.100.55' },
    });
    expect(p1.status).toBe(200);
    expect(p2.status).toBe(200);
    expect(p3.status).toBe(429);
  });

  it('enforces independent shared per-user and per-tenant quotas across instances and fails closed (503) on auth outage without leaking Redis details', async () => {
    // Org A / User 1: limit 2/user
    const u1a = await fetch(`${urlA}/probe/tenant`, {
      headers: { 'x-test-auth-org': 'org-a', 'x-test-auth-user': 'u-1' },
    });
    const u1b = await fetch(`${urlB}/probe/tenant`, {
      headers: { 'x-test-auth-org': 'org-a', 'x-test-auth-user': 'u-1' },
    });
    const u1c = await fetch(`${urlA}/probe/tenant`, {
      headers: { 'x-test-auth-org': 'org-a', 'x-test-auth-user': 'u-1' },
    });
    expect([u1a.status, u1b.status, u1c.status]).toEqual([200, 200, 429]);

    // Org A / User 2: still allowed (1 remaining before tenant limit=3 hits!)
    const u2a = await fetch(`${urlB}/probe/tenant`, {
      headers: { 'x-test-auth-org': 'org-a', 'x-test-auth-user': 'u-2' },
    });
    const u2b = await fetch(`${urlA}/probe/tenant`, {
      headers: { 'x-test-auth-org': 'org-a', 'x-test-auth-user': 'u-2' },
    });
    expect(u2a.status).toBe(200);
    expect(u2b.status).toBe(429); // Org A tenant limit (3) reached!

    // Org B / User 1: independent tenant bucket stays open!
    const orgB = await fetch(`${urlB}/probe/tenant`, {
      headers: { 'x-test-auth-org': 'org-b', 'x-test-auth-user': 'u-1' },
    });
    expect(orgB.status).toBe(200);

    // Outage policy verification against unreachable Redis port
    const deadMod = createProbeModule('redis://default:supersecret@127.0.0.1:1/0', `${prefix}-dead`, 'closed');
    const deadApp = await NestFactory.create(deadMod.ProbeModule, { logger: false, abortOnError: false });
    await deadApp.listen(0, '127.0.0.1');
    try {
      const deadUrl = await deadApp.getUrl();
      // General traffic degrades safely to local fallback (200)
      const pubRes = await fetch(`${deadUrl}/probe/public`);
      expect(pubRes.status).toBe(200);

      // Sensitive auth route fails closed (503) without leaking URI/credentials
      const authRes = await fetch(`${deadUrl}/probe/auth-sensitive`, { method: 'POST' });
      expect(authRes.status).toBe(503);
      const authText = await authRes.text();
      expect(authText).not.toContain('supersecret');
      expect(authText).not.toContain('127.0.0.1:1');
    } finally {
      await deadApp.close();
      await deadMod.redisService.onModuleDestroy();
    }
  });
});
