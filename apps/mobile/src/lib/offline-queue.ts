export interface OfflineQueuedAction {
  idempotencyKey: string;
  organizationId: string;
  method: 'POST' | 'PATCH';
  path: string;
  body: Record<string, unknown>;
  queuedAt: string;
  attempts: number;
  lastError: string | null;
}

export interface OfflineSyncResult {
  synced: number;
  failed: number;
  conflicts: number;
  remaining: number;
}

export interface OfflineQueueAdapter {
  execute(action: OfflineQueuedAction): Promise<{ ok: boolean; status: number; error?: string }>;
}

const DEFAULT_MAX_QUEUE_ITEMS = 250;
const MAX_RETRY_ATTEMPTS = 5;

/**
 * Deterministic, bounded, idempotent mobile offline action queue (J-01).
 * Ready to wrap AsyncStorage/SQLite persistence when React Native native builds are configured.
 */
export class OfflineActionQueue {
  private readonly items = new Map<string, OfflineQueuedAction>();

  constructor(private readonly maxEntries = DEFAULT_MAX_QUEUE_ITEMS) {}

  enqueue(action: Omit<OfflineQueuedAction, 'attempts' | 'lastError' | 'queuedAt'>): OfflineQueuedAction {
    const existing = this.items.get(action.idempotencyKey);
    if (existing) {
      return existing;
    }
    if (this.items.size >= this.maxEntries) {
      const oldestKey = this.items.keys().next().value;
      if (oldestKey !== undefined) {
        this.items.delete(oldestKey);
      }
    }
    const entry: OfflineQueuedAction = {
      ...action,
      queuedAt: new Date().toISOString(),
      attempts: 0,
      lastError: null,
    };
    this.items.set(entry.idempotencyKey, entry);
    return entry;
  }

  list(organizationId?: string): OfflineQueuedAction[] {
    const all = Array.from(this.items.values());
    return organizationId ? all.filter((i) => i.organizationId === organizationId) : all;
  }

  clearOrganization(organizationId: string): void {
    for (const [key, item] of this.items.entries()) {
      if (item.organizationId === organizationId) {
        this.items.delete(key);
      }
    }
  }

  async flush(activeOrganizationId: string, adapter: OfflineQueueAdapter): Promise<OfflineSyncResult> {
    let synced = 0;
    let failed = 0;
    let conflicts = 0;

    for (const [key, action] of Array.from(this.items.entries())) {
      // Never replay queued actions belonging to another organization.
      if (action.organizationId !== activeOrganizationId) {
        continue;
      }

      const res = await adapter.execute(action);
      if (res.ok) {
        this.items.delete(key);
        synced += 1;
        continue;
      }

      if (res.status === 409) {
        // Explicit conflict removal so server state wins until operator reconciles.
        this.items.delete(key);
        conflicts += 1;
        continue;
      }

      action.attempts += 1;
      action.lastError = res.error ?? `HTTP ${res.status}`;
      if (action.attempts >= MAX_RETRY_ATTEMPTS) {
        this.items.delete(key);
      }
      failed += 1;
    }

    return {
      synced,
      failed,
      conflicts,
      remaining: this.list(activeOrganizationId).length,
    };
  }
}
