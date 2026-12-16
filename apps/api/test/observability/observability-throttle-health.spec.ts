import {
  Controller,
  ExecutionContext,
  ForbiddenException,
  Get,
  Module,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import { ThrottlerException, ThrottlerModule } from '@nestjs/throttler';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FleetOsThrottlerGuard } from '../../src/common/throttle/fleetos-throttler.guard';
import {
  ATOMIC_THROTTLE_LUA,
  RedisThrottlerStorage,
} from '../../src/common/throttle/redis-throttler.storage';
import { TenantRateLimitGuard } from '../../src/common/throttle/tenant-rate-limit.guard';
import { ObjectStorageService } from '../../src/documents/object-storage.service';
import { HealthService } from '../../src/health/health.service';
import { CorrelationMiddleware, type CorrelatedRequest } from '../../src/observability/correlation.middleware';
import { MetricsController } from '../../src/observability/metrics.controller';
import { MetricsService } from '../../src/observability/metrics.service';
import type { PrismaService } from '../../src/prisma/prisma.service';
import type { RedisService } from '../../src/queues/redis.service';

describe('Phase M Observability, S3 Health Readiness & Distributed Throttler (M-02 to M-04)', () => {
  afterEach(() => {
    delete process.env.METRICS_SCRAPE_TOKEN;
    delete process.env.LOG_FORMAT;
    delete process.env.S3_ENDPOINT;
    delete process.env.S3_BUCKET;
    delete process.env.S3_ACCESS_KEY_ID;
    delete process.env.S3_SECRET_ACCESS_KEY;
    delete process.env.THROTTLE_USER_LIMIT_PER_MIN;
    delete process.env.THROTTLE_TENANT_LIMIT_PER_MIN;
    vi.restoreAllMocks();
  });

  it('M-02: protects /metrics with constant-time METRICS_SCRAPE_TOKEN, caps label cardinality, and renders throttle counters', () => {
    const metrics = new MetricsService();
    metrics.recordHttpRequest('GET', 200, 45);
    metrics.recordHttpRequest('TRACE_EVIL_INJECTED', 200, 12);
    metrics.recordThrottleDecision('auth', 'fail_closed');
    const controller = new MetricsController(metrics);

    expect(() => controller.getMetrics(undefined)).toThrow(ForbiddenException);
    process.env.METRICS_SCRAPE_TOKEN = 'too-short';
    expect(() => controller.getMetrics('Bearer too-short')).toThrow(ForbiddenException);

    process.env.METRICS_SCRAPE_TOKEN = 'scrape-secret-token-value-12345';
    expect(() => controller.getMetrics(undefined)).toThrow(UnauthorizedException);
    expect(() => controller.getMetrics('Basic scrape-secret-token-value-12345')).toThrow(UnauthorizedException);
    expect(() => controller.getMetrics('Bearer wrong-token')).toThrow(UnauthorizedException);
    expect(() => controller.getMetrics('Bearer scrape-secret-token-value-12345-extra')).toThrow(
      UnauthorizedException,
    );

    const text = controller.getMetrics('Bearer scrape-secret-token-value-12345');
    expect(text).toContain('fleetos_http_requests_total{method="GET",status_class="2xx"} 1');
    expect(text).toContain('fleetos_http_requests_total{method="OTHER",status_class="2xx"} 1');
    expect(text).not.toContain('TRACE_EVIL_INJECTED');
    expect(text).toContain('fleetos_throttle_decisions_total{throttler="auth",outcome="fail_closed"} 1');
    expect(text).toContain('fleetos_process_rss_bytes');
  });

  it('M-02: sanitizes x-request-id, attaches it to req, and strips query/fragments from JSON access logs', () => {
    process.env.LOG_FORMAT = 'json';
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const metrics = new MetricsService();
    const middleware = new CorrelationMiddleware(metrics);

    // Unsafe CRLF header must be replaced with a generated UUID
    const reqBad = {
      headers: { 'x-request-id': 'bad\r\nInjected: yes' },
      method: 'GET',
      originalUrl: '/api/v1/auth/me?token=secret-jwt#frag',
    } as unknown as CorrelatedRequest;
    const resHeadersBad = new Map<string, string>();
    const resBad = Object.assign(new EventEmitter(), {
      statusCode: 200,
      setHeader: (k: string, v: string) => resHeadersBad.set(k.toLowerCase(), v),
    });
    middleware.use(reqBad, resBad as never, () => undefined);
    expect(reqBad.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(resHeadersBad.get('x-request-id')).toBe(reqBad.requestId);
    resBad.emit('finish');

    const logged = String(writeSpy.mock.calls[0]?.[0] ?? '');
    const parsed = JSON.parse(logged) as Record<string, unknown>;
    expect(parsed.requestId).toBe(reqBad.requestId);
    expect(parsed.path).toBe('/api/v1/auth/me');
    expect(logged).not.toContain('secret-jwt');
    expect(logged).not.toContain('#frag');

    // Valid safe header is preserved
    const reqGood = {
      headers: { 'x-request-id': 'trace-req-12345678' },
      method: 'POST',
      originalUrl: '/api/v1/vehicles',
    } as unknown as CorrelatedRequest;
    const resGood = Object.assign(new EventEmitter(), {
      statusCode: 201,
      setHeader: vi.fn(),
    });
    middleware.use(reqGood, resGood as never, () => undefined);
    expect(reqGood.requestId).toBe('trace-req-12345678');
  });

  it('M-03: reports optional unconfigured S3 as ready, partial/invalid config as degraded, and rejects non-HTTP schemes', async () => {
    const prisma = { isDatabaseReady: vi.fn().mockResolvedValue(true) } as unknown as PrismaService;
    const redis = {
      getConfig: () => ({ driver: 'inline', workersEnabled: false }),
      ping: vi.fn().mockResolvedValue({ configured: false, healthy: false }),
    } as unknown as RedisService;

    const realStorage = new ObjectStorageService();
    const unconfiguredSvc = new HealthService(prisma, redis, undefined, undefined, realStorage);
    const r1 = await unconfiguredSvc.getReadiness();
    expect(r1.status).toBe('ready');
    expect(r1.storage).toBe('not_configured');

    // Partial configuration must report disconnected/degraded (never silently unconfigured)
    process.env.S3_ENDPOINT = 'ftp://127.0.0.1:9000';
    process.env.S3_BUCKET = 'fleetos-docs';
    process.env.S3_ACCESS_KEY_ID = 'key';
    process.env.S3_SECRET_ACCESS_KEY = 'secret';
    expect(realStorage.isConfigured()).toBe(false);
    const rBadScheme = await unconfiguredSvc.getReadiness();
    expect(rBadScheme.status).toBe('degraded');
    expect(rBadScheme.storage).toBe('disconnected');
    expect(unconfiguredSvc.getStatus().status).toBe('ok');

    // Presigned GET includes attachment disposition header safely signed in SigV4 query
    process.env.S3_ENDPOINT = 'http://127.0.0.1:9000';
    const signed = realStorage.createPresignedGetUrl(
      '11111111-1111-4111-8111-111111111111',
      'org/11111111-1111-4111-8111-111111111111/documents/a.pdf',
      120,
      new Date('2026-12-16T00:00:00.000Z'),
      'Policy "../2026".pdf',
    );
    expect(signed.url).toContain('response-content-disposition=attachment');
    expect(signed.url).not.toContain('..');
    // Verify AWS SigV4 strict ASCII code-point order: 'X-Amz-Algorithm' must precede 'response-content-disposition'
    expect(signed.url.indexOf('X-Amz-Algorithm=')).toBeLessThan(
      signed.url.indexOf('response-content-disposition='),
    );
  });

  it('M-04: executes atomic Lua eval on Redis, degrades default traffic locally, and fails closed on auth routes when Redis is configured and down', async () => {
    const metrics = new MetricsService();
    const fakeRedis = {
      status: 'ready',
      eval: vi.fn().mockResolvedValueOnce([1, 59_500, 0, 0]).mockResolvedValueOnce([3, 59_000, 1, 10_000]),
    };
    const storage = new RedisThrottlerStorage(
      {
        isConfigured: () => true,
        getOrCreateSharedClient: () => fakeRedis,
      } as unknown as RedisService,
      { authOutagePolicy: 'closed', metricsService: metrics },
    );

    const first = await storage.increment('ip:1', 60_000, 2, 10_000, 'default');
    expect(first).toEqual({ totalHits: 1, timeToExpire: 60, isBlocked: false, timeToBlockExpire: 0 });
    expect(fakeRedis.eval).toHaveBeenCalledWith(
      ATOMIC_THROTTLE_LUA,
      2,
      'fleetos:throttle:default:ip:1',
      'fleetos:throttle:default:ip:1:blocked',
      '60000',
      '2',
      '10000',
    );

    const blocked = await storage.increment('ip:1', 60_000, 2, 10_000, 'default');
    expect(blocked.isBlocked).toBe(true);
    expect(blocked.timeToBlockExpire).toBe(10);

    // Outage behavior: default degrades safely to bounded local counter, auth fails closed (503, zero Redis URI leak)
    const failingStorage = new RedisThrottlerStorage(
      {
        isConfigured: () => true,
        getOrCreateSharedClient: () => ({
          status: 'ready',
          eval: vi.fn().mockRejectedValue(new Error('ECONNREFUSED redis://user:topsecret@10.0.0.5:6379')),
        }),
      } as unknown as RedisService,
      { authOutagePolicy: 'closed', maxFallbackEntries: 2, metricsService: metrics },
    );

    const f1 = await failingStorage.increment('ip:2', 60_000, 1, 10_000, 'default');
    const f2 = await failingStorage.increment('ip:2', 60_000, 1, 10_000, 'default');
    expect(f1.isBlocked).toBe(false);
    expect(f2.isBlocked).toBe(true);

    try {
      await failingStorage.increment('ip:3', 60_000, 5, 10_000, 'auth');
      throw new Error('Expected ServiceUnavailableException');
    } catch (err) {
      expect(err).toBeInstanceOf(ServiceUnavailableException);
      expect(String((err as Error).message)).not.toContain('topsecret');
      expect(String((err as Error).message)).not.toContain('10.0.0.5');
    }
  });

  it('M-04: ignores spoofed X-Forwarded-For/X-Tenant-Id headers and enforces separate per-user and per-tenant quotas', async () => {
    const guard = new FleetOsThrottlerGuard(
      { throttlers: [] },
      {} as never,
      new Reflector(),
    );
    const tracker = await (guard as unknown as { getTracker: (r: Record<string, unknown>) => Promise<string> }).getTracker({
      ip: '198.51.100.7',
      headers: { 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8' },
    });
    expect(tracker).toBe('198.51.100.7');

    process.env.THROTTLE_USER_LIMIT_PER_MIN = '1';
    process.env.THROTTLE_TENANT_LIMIT_PER_MIN = '5';
    const localStorage = new RedisThrottlerStorage(undefined, { authOutagePolicy: 'local_fallback' });
    const tenantGuard = new TenantRateLimitGuard(new Reflector(), localStorage);

    const makeCtx = (orgId: string, userId: string) =>
      ({
        getHandler: () => () => undefined,
        getClass: () => class Dummy {},
        switchToHttp: () => ({
          getRequest: () => ({
            auth: { organizationId: orgId, userId },
            headers: { 'x-tenant-id': 'spoofed-org', 'x-user-id': 'spoofed-user' },
          }),
          getResponse: () => ({ setHeader: vi.fn() }),
        }),
      }) as unknown as ExecutionContext;

    expect(await tenantGuard.canActivate(makeCtx('org-a', 'user-1'))).toBe(true);
    await expect(tenantGuard.canActivate(makeCtx('org-a', 'user-1'))).rejects.toThrow(ThrottlerException);
    // Distinct user in same org and distinct tenant remain unaffected
    expect(await tenantGuard.canActivate(makeCtx('org-a', 'user-2'))).toBe(true);
    expect(await tenantGuard.canActivate(makeCtx('org-b', 'user-1'))).toBe(true);
  });

  it('M-04: boots NestJS DI container cleanly with FleetOsThrottlerGuard and TenantRateLimitGuard under Vitest', async () => {
    @Controller('di-probe')
    class DiProbeController {
      @Get()
      ping() {
        return { ok: true };
      }
    }
    @Module({
      imports: [
        ThrottlerModule.forRoot({
          throttlers: [{ name: 'default', ttl: 60_000, limit: 10 }],
          storage: new RedisThrottlerStorage(undefined, { authOutagePolicy: 'local_fallback' }),
        }),
      ],
      controllers: [DiProbeController],
      providers: [
        { provide: APP_GUARD, useClass: FleetOsThrottlerGuard },
        { provide: APP_GUARD, useClass: TenantRateLimitGuard },
      ],
    })
    class DiProbeModule {}

    const app = await NestFactory.create(DiProbeModule, { logger: false, abortOnError: false });
    await app.init();
    await app.close();
  });
});
