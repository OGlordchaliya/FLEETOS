#!/usr/bin/env node
/**
 * Reproducible FleetOS GPS Webhook Load Benchmark Harness (L-02).
 * Explicitly opt-in: requires BENCHMARK_TARGET_URL and BENCHMARK_WEBHOOK_SECRET.
 * Never invents measurements; prints actual observed p50/p95/p99 latency and error counts.
 */
import { createHmac, randomUUID } from 'node:crypto';

const targetUrl = process.env.BENCHMARK_TARGET_URL?.trim();
const secret = process.env.BENCHMARK_WEBHOOK_SECRET?.trim();
const totalRequests = Math.min(Math.max(Number(process.env.BENCHMARK_REQUESTS ?? 100), 1), 50_000);
const concurrency = Math.min(Math.max(Number(process.env.BENCHMARK_CONCURRENCY ?? 10), 1), 200);
const deviceId = process.env.BENCHMARK_DEVICE_ID?.trim() || 'BENCH-DEV-001';

if (!targetUrl || !secret) {
  console.error(
    'Usage: BENCHMARK_TARGET_URL=https://staging/api/v1/gps/webhooks/<configId> BENCHMARK_WEBHOOK_SECRET=<secret> node infra/load/telemetry-benchmark.mjs',
  );
  process.exit(1);
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function sendOne(index) {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = `bench-${randomUUID()}`;
  const rawBody = JSON.stringify({
    deviceIdentifier: deviceId,
    latitude: 19.076 + (index % 100) * 0.0001,
    longitude: 72.8777 + (index % 100) * 0.0001,
    speedKmh: 45,
    recordedAt: new Date(Date.now() - index * 100).toISOString(),
  });
  const sig = `sha256=${createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex')}`;

  const started = performance.now();
  try {
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-fleetos-timestamp': ts,
        'x-fleetos-signature': sig,
        'x-fleetos-nonce': nonce,
      },
      body: rawBody,
    });
    return { ok: res.ok, status: res.status, ms: performance.now() - started };
  } catch {
    return { ok: false, status: 0, ms: performance.now() - started };
  }
}

async function main() {
  const latencies = [];
  let succeeded = 0;
  let failed = 0;
  let nextIdx = 0;
  const t0 = performance.now();

  const workers = Array.from({ length: concurrency }, async () => {
    while (nextIdx < totalRequests) {
      const i = nextIdx++;
      const res = await sendOne(i);
      latencies.push(res.ms);
      if (res.ok) succeeded += 1;
      else failed += 1;
    }
  });

  await Promise.all(workers);
  const elapsedSec = (performance.now() - t0) / 1000;
  latencies.sort((a, b) => a - b);

  console.log(
    JSON.stringify(
      {
        targetUrl: targetUrl.split('?')[0],
        totalRequests,
        concurrency,
        succeeded,
        failed,
        elapsedSec: Number(elapsedSec.toFixed(3)),
        requestsPerSec: Number((totalRequests / Math.max(elapsedSec, 0.001)).toFixed(2)),
        latencyMs: {
          p50: Number(percentile(latencies, 50).toFixed(2)),
          p95: Number(percentile(latencies, 95).toFixed(2)),
          p99: Number(percentile(latencies, 99).toFixed(2)),
        },
      },
      null,
      2,
    ),
  );
  process.exit(failed > 0 ? 1 : 0);
}

void main();
