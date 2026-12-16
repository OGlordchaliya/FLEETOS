import { Injectable } from '@nestjs/common';

const ALLOWED_HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']);
const ALLOWED_THROTTLERS = new Set(['default', 'auth', 'tenant', 'user']);
export type ThrottleOutcome = 'allowed' | 'blocked' | 'fallback' | 'fail_closed';

@Injectable()
export class MetricsService {
  private readonly requestsByStatus = new Map<string, number>();
  private readonly throttleDecisions = new Map<string, number>();
  private durationSumMs = 0;
  private durationCount = 0;

  recordHttpRequest(method: string, statusCode: number, durationMs: number): void {
    const upper = method.toUpperCase();
    const safeMethod = ALLOWED_HTTP_METHODS.has(upper) ? upper : 'OTHER';
    const cls = Math.floor(statusCode / 100);
    const safeStatusClass = cls >= 1 && cls <= 5 ? `${cls}xx` : 'unknown';
    const bucket = `${safeMethod}_${safeStatusClass}`;
    this.requestsByStatus.set(bucket, (this.requestsByStatus.get(bucket) ?? 0) + 1);
    this.durationSumMs += Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
    this.durationCount += 1;
  }

  recordThrottleDecision(throttlerName: string, outcome: ThrottleOutcome): void {
    const safeName = ALLOWED_THROTTLERS.has(throttlerName) ? throttlerName : 'other';
    const bucket = `${safeName}_${outcome}`;
    this.throttleDecisions.set(bucket, (this.throttleDecisions.get(bucket) ?? 0) + 1);
  }

  renderPrometheusText(): string {
    const lines: string[] = [
      '# HELP fleetos_http_requests_total Total HTTP requests processed by method and status class.',
      '# TYPE fleetos_http_requests_total counter',
    ];
    for (const [key, count] of this.requestsByStatus.entries()) {
      const [method, statusClass] = key.split('_');
      lines.push(`fleetos_http_requests_total{method="${method}",status_class="${statusClass}"} ${count}`);
    }
    lines.push(
      '# HELP fleetos_throttle_decisions_total Rate-limit decisions by throttler policy and outcome.',
      '# TYPE fleetos_throttle_decisions_total counter',
    );
    for (const [key, count] of this.throttleDecisions.entries()) {
      const sep = key.indexOf('_');
      const throttler = key.slice(0, sep);
      const outcome = key.slice(sep + 1);
      lines.push(`fleetos_throttle_decisions_total{throttler="${throttler}",outcome="${outcome}"} ${count}`);
    }
    lines.push(
      '# HELP fleetos_http_request_duration_ms_sum Sum of HTTP request durations in milliseconds.',
      '# TYPE fleetos_http_request_duration_ms_sum counter',
      `fleetos_http_request_duration_ms_sum ${Math.round(this.durationSumMs)}`,
      '# HELP fleetos_http_request_duration_ms_count Count of timed HTTP requests.',
      '# TYPE fleetos_http_request_duration_ms_count counter',
      `fleetos_http_request_duration_ms_count ${this.durationCount}`,
      '# HELP fleetos_process_uptime_seconds Process uptime in seconds.',
      '# TYPE fleetos_process_uptime_seconds gauge',
      `fleetos_process_uptime_seconds ${Math.round(process.uptime())}`,
      '# HELP fleetos_process_rss_bytes Resident set memory in bytes.',
      '# TYPE fleetos_process_rss_bytes gauge',
      `fleetos_process_rss_bytes ${process.memoryUsage().rss}`,
    );
    return `${lines.join('\n')}\n`;
  }
}
