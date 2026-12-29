import { ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { HealthController } from '../src/health/health.controller';
import { HealthService } from '../src/health/health.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import type { MaintenanceSweeperWorker } from '../src/queues/maintenance-sweeper.worker';
import { resolveQueueRuntimeConfig } from '../src/queues/queue.config';
import { RedisService } from '../src/queues/redis.service';
import type { TelemetryIngestWorker } from '../src/queues/telemetry-ingest.worker';
import type { WorkerComponentHealth } from '../src/queues/worker-health';

function createWorkerStub(
  handler: (redisHealthy: boolean) => WorkerComponentHealth,
): TelemetryIngestWorker & MaintenanceSweeperWorker {
  return {
    getHealthStatus: vi.fn((redisHealthy: boolean) => handler(redisHealthy)),
  } as unknown as TelemetryIngestWorker & MaintenanceSweeperWorker;
}

describe('HealthService & Worker Runtime Readiness Monitoring (D1-AUDIT-01)', () => {
  const readyDb = { isDatabaseReady: vi.fn().mockResolvedValue(true) } as unknown as PrismaService;
  const healthyBullmqPing = {
    configured: true,
    driver: 'bullmq' as const,
    healthy: true,
    latencyMs: 2,
  };

  it('preserves GET /health liveness contract without external dependencies', () => {
    const controller = new HealthController(new HealthService());
    const result = controller.getHealth();

    expect(result.status).toBe('ok');
    expect(result.service).toBe('fleetos-api');
    expect(Date.parse(result.timestamp)).not.toBeNaN();
  });

  it('supports separate API-only deployment config cleanly via ENABLE_QUEUE_WORKERS=false', () => {
    const prevEnv = process.env.NODE_ENV;
    const prevDriver = process.env.QUEUE_DRIVER;
    const prevRedis = process.env.REDIS_URL;
    const prevWorkers = process.env.ENABLE_QUEUE_WORKERS;

    try {
      process.env.NODE_ENV = 'production';
      process.env.QUEUE_DRIVER = 'bullmq';
      process.env.REDIS_URL = 'redis://cache.internal:6379/0';
      process.env.ENABLE_QUEUE_WORKERS = 'false';
      expect(resolveQueueRuntimeConfig()).toMatchObject({
        driver: 'bullmq',
        workersEnabled: false,
      });

      delete process.env.ENABLE_QUEUE_WORKERS;
      expect(resolveQueueRuntimeConfig()).toMatchObject({
        driver: 'bullmq',
        workersEnabled: true,
      });
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevDriver === undefined) delete process.env.QUEUE_DRIVER;
      else process.env.QUEUE_DRIVER = prevDriver;
      if (prevRedis === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = prevRedis;
      if (prevWorkers === undefined) delete process.env.ENABLE_QUEUE_WORKERS;
      else process.env.ENABLE_QUEUE_WORKERS = prevWorkers;
    }
  });

  it('Redis connected + workers disabled (API-only / separate worker deployment): reports API ready while explicitly reporting workers disabled', async () => {
    const redisService = {
      getConfig: vi.fn().mockReturnValue({
        driver: 'bullmq',
        redisUrl: 'redis://localhost:6379',
        concurrency: 4,
        offlineSweeperCron: '*/2 * * * *',
        webhookReceiptReaperCron: '*/15 * * * *',
        workersEnabled: false,
      }),
      ping: vi.fn().mockResolvedValue(healthyBullmqPing),
    } as unknown as RedisService;

    const controller = new HealthController(new HealthService(readyDb, redisService));
    const status = await controller.getReadiness();

    expect(status.status).toBe('ready');
    expect(status.database).toBe('connected');
    expect(status.queueDriver).toBe('bullmq');
    expect(status.redis).toBe('connected');
    expect(status.workers).toEqual({
      status: 'disabled',
      enabled: false,
      deploymentMode: 'api_only',
      telemetryIngest: { status: 'disabled', initialized: false, running: false },
      maintenanceSweeper: { status: 'disabled', initialized: false, running: false },
    });
  });

  it('Redis disconnected: reports degraded readiness and throws 503 with workers unavailable', async () => {
    const redisService = {
      getConfig: vi.fn().mockReturnValue({
        driver: 'bullmq',
        redisUrl: 'redis://localhost:6379',
        workersEnabled: true,
      }),
      ping: vi.fn().mockResolvedValue({
        configured: true,
        driver: 'bullmq',
        healthy: false,
        error: 'ECONNREFUSED',
      }),
    } as unknown as RedisService;

    const ingest = createWorkerStub((redisHealthy) =>
      redisHealthy
        ? { status: 'running', initialized: true, running: true }
        : { status: 'unavailable', initialized: true, running: false, error: 'Redis connection unavailable' },
    );
    const sweeper = createWorkerStub((redisHealthy) =>
      redisHealthy
        ? { status: 'running', initialized: true, running: true }
        : { status: 'unavailable', initialized: true, running: false, error: 'Redis connection unavailable' },
    );

    const service = new HealthService(readyDb, redisService, ingest, sweeper);
    const controller = new HealthController(service);
    const status = await service.getReadiness();

    expect(status.status).toBe('degraded');
    expect(status.redis).toBe('disconnected');
    expect(status.workers.status).toBe('unavailable');
    expect(status.workers.deploymentMode).toBe('combined');
    expect(status.workers.telemetryIngest.status).toBe('unavailable');
    expect(status.workers.maintenanceSweeper.status).toBe('unavailable');

    await expect(controller.getReadiness()).rejects.toThrow(ServiceUnavailableException);
  });

  it('does NOT report ready when workersEnabled=true if workers are unregistered, initializing, or failed initialization', async () => {
    const enabledRedis = {
      getConfig: vi.fn().mockReturnValue({
        driver: 'bullmq',
        redisUrl: 'redis://localhost:6379',
        workersEnabled: true,
      }),
      ping: vi.fn().mockResolvedValue(healthyBullmqPing),
    } as unknown as RedisService;

    // 1. Workers enabled in config, but worker services not registered in process -> unavailable & 503
    const missingWorkersController = new HealthController(new HealthService(readyDb, enabledRedis));
    let thrownResponse: unknown;
    try {
      await missingWorkersController.getReadiness();
    } catch (err) {
      expect(err).toBeInstanceOf(ServiceUnavailableException);
      thrownResponse = (err as ServiceUnavailableException).getResponse();
    }
    expect(thrownResponse).toMatchObject({
      status: 'degraded',
      redis: 'connected',
      workers: {
        status: 'unavailable',
        enabled: true,
        deploymentMode: 'combined',
        telemetryIngest: { status: 'unavailable' },
        maintenanceSweeper: { status: 'unavailable' },
      },
    });

    // 2. Workers initializing (awaiting BullMQ 'ready' event) -> initializing & degraded 503
    const initializingHealth = new HealthService(
      readyDb,
      enabledRedis,
      createWorkerStub(() => ({ status: 'initializing', initialized: false, running: false })),
      createWorkerStub(() => ({ status: 'running', initialized: true, running: true })),
    );
    const initStatus = await initializingHealth.getReadiness();
    expect(initStatus.status).toBe('degraded');
    expect(initStatus.workers.status).toBe('initializing');

    // 3. Single worker initialization failure -> unavailable & 503 even when sibling is running
    const failedHealth = new HealthService(
      readyDb,
      enabledRedis,
      createWorkerStub(() => ({ status: 'running', initialized: true, running: true })),
      createWorkerStub(() => ({
        status: 'unavailable',
        initialized: false,
        running: false,
        error: 'Worker initialization failure',
      })),
    );
    const failedStatus = await failedHealth.getReadiness();
    expect(failedStatus.status).toBe('degraded');
    expect(failedStatus.workers.status).toBe('unavailable');
    expect(failedStatus.workers.maintenanceSweeper.error).toBe('Worker initialization failure');
  });

  it('Workers enabled and initialized: transitions from initializing to running cleanly once workers report ready', async () => {
    const enabledRedis = {
      getConfig: vi.fn().mockReturnValue({
        driver: 'bullmq',
        redisUrl: 'redis://localhost:6379',
        workersEnabled: true,
      }),
      ping: vi.fn().mockResolvedValue(healthyBullmqPing),
    } as unknown as RedisService;

    const controller = new HealthController(
      new HealthService(
        readyDb,
        enabledRedis,
        createWorkerStub(() => ({ status: 'running', initialized: true, running: true })),
        createWorkerStub(() => ({ status: 'running', initialized: true, running: true })),
      ),
    );

    const readyStatus = await controller.getReadiness();
    expect(readyStatus.status).toBe('ready');
    expect(readyStatus.redis).toBe('connected');
    expect(readyStatus.workers).toEqual({
      status: 'running',
      enabled: true,
      deploymentMode: 'combined',
      telemetryIngest: { status: 'running', initialized: true, running: true },
      maintenanceSweeper: { status: 'running', initialized: true, running: true },
    });
  });

  it('degrades readiness (503) when AV_SCANNER=clamav is explicitly enabled but daemon is unreachable', async () => {
    const mockAv = {
      checkHealth: vi.fn().mockResolvedValue({
        configured: true,
        healthy: false,
        status: 'disconnected' as const,
        engine: 'clamav',
        error: 'ClamAV daemon unreachable',
      }),
    };
    const controller = new HealthController(
      new HealthService(readyDb, undefined, undefined, undefined, undefined, mockAv as never),
    );
    await expect(controller.getReadiness()).rejects.toThrow(ServiceUnavailableException);
  });

  it('AUDIT-NEW-35: distinguishes TCP/TLS configured, active, verified, and policy-drift states in /health/ready', async () => {
    const activeVerifiedTcp = {
      getStatus: vi.fn().mockReturnValue({
        enabled: true,
        configured: true,
        listening: true,
        state: 'active',
        host: '127.0.0.1',
        port: 5027,
        tlsEnabled: true,
        mtlsEnabled: true,
        mtlsConfigured: true,
        tlsCertExpiresAt: new Date(Date.now() + 86_400_000 * 30).toISOString(),
        tlsCertFingerprint256: 'AA:BB:CC',
        lastTlsRotationStatus: 'succeeded',
        lastClientError: null,
        rejectedClientHandshakes: 0,
        lastError: null,
      }),
    };
    const healthyCtrl = new HealthController(
      new HealthService(readyDb, undefined, undefined, undefined, undefined, undefined, activeVerifiedTcp as never),
    );
    const healthyRes = await healthyCtrl.getReadiness();
    expect(healthyRes.status).toBe('ready');
    expect(healthyRes.tcpIngest).toMatchObject({
      status: 'active',
      configured: true,
      validated: true,
      active: true,
      verified: true,
      operationallyReady: true,
      policySynchronized: true,
      tlsEnabled: true,
      mtlsEnabled: true,
      mtlsConfigured: true,
    });

    // Policy drift: env requires mTLS but listener is still TLS-only -> active yet unverified & degraded 503
    const driftedTcp = {
      getStatus: vi.fn().mockReturnValue({
        enabled: true,
        configured: true,
        validated: true,
        listening: true,
        state: 'active',
        lastRestartStatus: 'none',
        host: '127.0.0.1',
        port: 5027,
        tlsEnabled: true,
        mtlsEnabled: false,
        mtlsConfigured: true,
        tlsCertExpiresAt: new Date(Date.now() + 86_400_000 * 30).toISOString(),
        tlsCertFingerprint256: 'AA:BB:CC',
        lastTlsRotationStatus: 'failed',
        lastClientError: null,
        rejectedClientHandshakes: 0,
        lastError: 'Cannot transition a TLS-only listener to mTLS via certificate hot-reload',
      }),
    };
    const driftedCtrl = new HealthController(
      new HealthService(readyDb, undefined, undefined, undefined, undefined, undefined, driftedTcp as never),
    );
    await expect(driftedCtrl.getReadiness()).rejects.toThrow(ServiceUnavailableException);
    const driftedStatus = await new HealthService(
      readyDb,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      driftedTcp as never,
    ).getReadiness();
    expect(driftedStatus.tcpIngest).toMatchObject({
      status: 'active',
      validated: true,
      active: true,
      verified: false,
      operationallyReady: false,
      policySynchronized: false,
      mtlsEnabled: false,
      mtlsConfigured: true,
    });

    // Restarting state surfaces 'restarting' + operationallyReady=false -> HTTP 503 degraded
    const restartingTcp = {
      getStatus: vi.fn().mockReturnValue({
        enabled: true,
        configured: true,
        validated: true,
        active: false,
        operationallyReady: false,
        listening: false,
        state: 'restarting',
        lastRestartStatus: 'none',
        tlsEnabled: false,
        mtlsEnabled: false,
        mtlsConfigured: true,
        tlsCertExpiresAt: null,
        tlsCertFingerprint256: null,
        lastTlsRotationStatus: 'none',
        lastClientError: null,
        rejectedClientHandshakes: 0,
        lastError: null,
      }),
    };
    const restartingCtrl = new HealthController(
      new HealthService(readyDb, undefined, undefined, undefined, undefined, undefined, restartingTcp as never),
    );
    await expect(restartingCtrl.getReadiness()).rejects.toThrow(ServiceUnavailableException);
    const restartingStatus = await new HealthService(
      readyDb,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      restartingTcp as never,
    ).getReadiness();
    expect(restartingStatus.tcpIngest).toMatchObject({
      status: 'restarting',
      configured: true,
      validated: true,
      active: false,
      operationallyReady: false,
    });

    // Failed restart state surfaces 'unavailable' + validated=false -> HTTP 503 degraded
    const failedRestartTcp = {
      getStatus: vi.fn().mockReturnValue({
        enabled: true,
        configured: true,
        validated: false,
        active: false,
        operationallyReady: false,
        listening: false,
        state: 'error',
        lastRestartStatus: 'failed',
        tlsEnabled: false,
        mtlsEnabled: false,
        mtlsConfigured: true,
        tlsCertExpiresAt: null,
        tlsCertFingerprint256: null,
        lastTlsRotationStatus: 'none',
        lastClientError: null,
        rejectedClientHandshakes: 0,
        lastError: 'listen EADDRINUSE',
      }),
    };
    const failedCtrl = new HealthController(
      new HealthService(readyDb, undefined, undefined, undefined, undefined, undefined, failedRestartTcp as never),
    );
    await expect(failedCtrl.getReadiness()).rejects.toThrow(ServiceUnavailableException);

    // BullMQ Redis outage marks tcpIngest operationallyReady=false even while socket stays bound
    const downRedis = {
      getConfig: vi.fn().mockReturnValue({ driver: 'bullmq', workersEnabled: false }),
      ping: vi.fn().mockResolvedValue({ configured: true, driver: 'bullmq', healthy: false }),
    } as unknown as RedisService;
    const bullmqOutageHealth = new HealthService(
      readyDb,
      downRedis,
      undefined,
      undefined,
      undefined,
      undefined,
      activeVerifiedTcp as never,
    );
    const bullmqOutageRes = await bullmqOutageHealth.getReadiness();
    expect(bullmqOutageRes.status).toBe('degraded');
    expect(bullmqOutageRes.tcpIngest).toMatchObject({
      status: 'active',
      configured: true,
      validated: true,
      active: true,
      verified: true,
      operationallyReady: false,
    });
  });
});
