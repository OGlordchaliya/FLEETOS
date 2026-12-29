/**
 * Isolated BullMQ v5 / ioredis teardown compatibility shim (`bullmq@^5.81.6`, `ioredis@^5.11.1`).
 *
 * Upstream root cause in `bullmq@5.81.6` (`RedisConnection.close()`):
 * 1. `RedisConnection` constructor attaches `this.initializing.catch(err => this.emit('error', err))`
 *    and creates `this._client` (`ioredis`) on connect/retry.
 * 2. When `Queue.close()` or `Worker.close()` runs while `status === 'initializing'` or mid-retry,
 *    `RedisConnection.close()` calls `this._client.disconnect()` and synchronously executes
 *    `this._client.off('error', ...)` + `this.removeAllListeners()` in its `finally` block BEFORE
 *    in-flight `this.initializing` rejections or queued libuv socket errors finish settling.
 * 3. `EventEmitter.emit('error', err)` with zero remaining `'error'` listeners re-throws `err`,
 *    turning a normal teardown into an `unhandledRejection` / `ERR_UNHANDLED_ERROR`.
 *
 * Design rules:
 * - Attach handlers on the public BullMQ resource (`on('error')`, `client` promise) first.
 * - Isolate optional internal `connection` / `blockingConnection` / `_client` access safely with
 *   runtime shape checks so upstream internal refactors degrade gracefully instead of crashing.
 * - Use a single shared noop handler reference and `listeners('error')` check so repeated/idempotent
 *   shutdown calls never accumulate listeners or trigger `MaxListenersExceededWarning`, and restore
 *   `removeAllListeners` after `close()` finishes.
 */

interface EventEmitterLike {
  on?: (event: string | symbol, listener: (...args: unknown[]) => void) => unknown;
  listeners?: (event: string | symbol) => unknown[];
  removeAllListeners?: (eventName?: string | symbol) => unknown;
}

interface BullMqConnectionCompat extends EventEmitterLike {
  initializing?: Promise<unknown>;
  _client?: EventEmitterLike;
}

export interface BullMqClosableResource {
  close?: (force?: boolean) => Promise<void>;
  on?: (event: string | symbol, listener: (...args: unknown[]) => void) => unknown;
  listeners?: (event: string | symbol) => unknown[];
  client?: Promise<unknown>;
  connection?: BullMqConnectionCompat;
  blockingConnection?: BullMqConnectionCompat;
}

const NOOP_ERROR_LISTENER = (): void => undefined;

function attachNoopErrorOnce(emitter: EventEmitterLike | null | undefined): void {
  if (!emitter || typeof emitter.on !== 'function') {
    return;
  }
  const existing = typeof emitter.listeners === 'function' ? emitter.listeners('error') : null;
  if (existing && existing.includes(NOOP_ERROR_LISTENER)) {
    return;
  }
  emitter.on('error', NOOP_ERROR_LISTENER);
}

/**
 * Safely closes a BullMQ Queue or Worker even while its underlying ioredis connection is still
 * initializing, reconnecting after a disconnect, or called multiple times during shutdown.
 */
export async function closeBullMqResourceSafely(
  resource: BullMqClosableResource | null | undefined,
): Promise<void> {
  if (!resource || typeof resource.close !== 'function') {
    return;
  }

  // 1. Protect public QueueBase EventEmitter & public `client` initialization promise first.
  attachNoopErrorOnce(resource);
  const pendingInitPromises: Array<Promise<unknown>> = [];
  if (resource.client && typeof (resource.client as Promise<unknown>).then === 'function') {
    const publicClientPromise = Promise.resolve(resource.client).catch(NOOP_ERROR_LISTENER);
    pendingInitPromises.push(publicClientPromise);
  }

  // 2. Isolated BullMQ v5 `RedisConnection` / `blockingConnection` teardown guard.
  const conns = [resource.connection, resource.blockingConnection].filter(
    (conn): conn is BullMqConnectionCompat => Boolean(conn && typeof conn === 'object'),
  );
  const restoredFns: Array<() => void> = [];

  for (const conn of conns) {
    attachNoopErrorOnce(conn);
    attachNoopErrorOnce(conn._client);

    if (typeof conn.removeAllListeners === 'function') {
      const origRemoveAllListeners = conn.removeAllListeners;
      conn.removeAllListeners = function guardedRemoveAllListeners(eventName?: string | symbol) {
        const result = origRemoveAllListeners.apply(this, eventName !== undefined ? [eventName] : []);
        attachNoopErrorOnce(conn);
        attachNoopErrorOnce(conn._client);
        return result;
      };
      restoredFns.push(() => {
        if (conn.removeAllListeners !== origRemoveAllListeners) {
          conn.removeAllListeners = origRemoveAllListeners;
        }
      });
    }

    if (conn.initializing && typeof (conn.initializing as Promise<unknown>).then === 'function') {
      pendingInitPromises.push(Promise.resolve(conn.initializing).catch(NOOP_ERROR_LISTENER));
    }
  }

  try {
    await resource.close();
  } finally {
    for (const restore of restoredFns) {
      restore();
    }
    attachNoopErrorOnce(resource);
    for (const conn of conns) {
      attachNoopErrorOnce(conn);
      attachNoopErrorOnce(conn._client);
    }

    if (pendingInitPromises.length > 0) {
      await Promise.race([
        Promise.allSettled(pendingInitPromises),
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 25);
          timer.unref?.();
        }),
      ]);
    }
  }
}
