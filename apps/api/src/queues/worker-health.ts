import type { Worker } from 'bullmq';
import { sanitizeConnectionErrorMessage } from './queue.config';

export type WorkerComponentStatus = 'disabled' | 'initializing' | 'running' | 'unavailable';

export type WorkerDeploymentMode = 'inline' | 'combined' | 'api_only';

export interface WorkerComponentHealth {
  status: WorkerComponentStatus;
  initialized: boolean;
  running: boolean;
  error?: string;
}

export interface WorkersReadiness {
  status: WorkerComponentStatus;
  enabled: boolean;
  deploymentMode: WorkerDeploymentMode;
  telemetryIngest: WorkerComponentHealth;
  maintenanceSweeper: WorkerComponentHealth;
}

type LifecyclePhase = 'uninitialized' | 'initializing' | 'ready' | 'failed' | 'closing' | 'closed';

/**
 * Shared runtime health tracker for BullMQ worker services so `/health/ready`
 * inspects actual worker initialization, Redis readiness, and error/shutdown state
 * rather than relying solely on `ENABLE_QUEUE_WORKERS` env flags.
 */
export class WorkerHealthTracker {
  private phase: LifecyclePhase = 'uninitialized';
  private lastError: string | null = null;

  markInitializing(): void {
    this.phase = 'initializing';
    this.lastError = null;
  }

  markInitFailed(error: unknown): void {
    this.phase = 'failed';
    this.lastError = sanitizeConnectionErrorMessage(error);
  }

  markClosing(): void {
    this.phase = 'closing';
  }

  markClosed(): void {
    this.phase = 'closed';
  }

  attachWorkerEvents(
    worker: Pick<Worker, 'on'>,
    onError?: (sanitizedMessage: string) => void,
  ): void {
    worker.on('ready', () => {
      if (this.phase !== 'closing' && this.phase !== 'closed') {
        this.phase = 'ready';
        this.lastError = null;
      }
    });

    worker.on('error', (error) => {
      const sanitized = sanitizeConnectionErrorMessage(error);
      this.lastError = sanitized;
      if (this.phase !== 'closing' && this.phase !== 'closed' && this.phase !== 'failed') {
        this.phase = 'initializing';
      }
      onError?.(sanitized);
    });

    worker.on('closing', () => {
      this.phase = 'closing';
    });

    worker.on('closed', () => {
      this.phase = 'closed';
    });
  }

  getHealth(
    workersEnabled: boolean,
    worker: Pick<Worker, 'isRunning' | 'isPaused'> | null,
    redisHealthy: boolean,
  ): WorkerComponentHealth {
    if (!workersEnabled) {
      return {
        status: 'disabled',
        initialized: false,
        running: false,
      };
    }

    if (this.phase === 'failed' || this.phase === 'closing' || this.phase === 'closed') {
      return {
        status: 'unavailable',
        initialized: false,
        running: false,
        ...(this.lastError ? { error: this.lastError } : {}),
      };
    }

    if (!redisHealthy) {
      return {
        status: 'unavailable',
        initialized: this.phase === 'ready',
        running: false,
        error: this.lastError ?? 'Redis connection unavailable',
      };
    }

    if (this.lastError) {
      return {
        status: 'unavailable',
        initialized: false,
        running: false,
        error: this.lastError,
      };
    }

    if (this.phase === 'uninitialized' || !worker) {
      return {
        status: this.phase === 'uninitialized' ? 'initializing' : 'unavailable',
        initialized: false,
        running: false,
      };
    }

    const running = worker.isRunning() && !worker.isPaused();
    if (this.phase !== 'ready' || !running) {
      return {
        status: 'initializing',
        initialized: false,
        running,
      };
    }

    return {
      status: 'running',
      initialized: true,
      running: true,
    };
  }
}
