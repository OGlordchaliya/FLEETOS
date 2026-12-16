import { Injectable, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { MetricsService } from './metrics.service';

const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

export interface CorrelatedRequest extends Request {
  requestId?: string;
}

@Injectable()
export class CorrelationMiddleware implements NestMiddleware {
  constructor(private readonly metricsService: MetricsService) {}

  use(req: CorrelatedRequest, res: Response, next: NextFunction): void {
    const incoming = req.headers['x-request-id'];
    const requestId =
      typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming.trim())
        ? incoming.trim()
        : randomUUID();
    const startMs = Date.now();
    req.requestId = requestId;
    res.setHeader('x-request-id', requestId);

    res.on('finish', () => {
      const durationMs = Date.now() - startMs;
      this.metricsService.recordHttpRequest(req.method, res.statusCode, durationMs);
      if (process.env.LOG_FORMAT === 'json') {
        const rawPath = (req.originalUrl || req.url || '/').split(/[?#]/)[0] || '/';
        const safePath = rawPath.replace(/[\r\n\t\0]/g, '').slice(0, 256);
        const record = JSON.stringify({
          level: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
          ts: new Date().toISOString(),
          requestId,
          method: req.method,
          path: safePath,
          status: res.statusCode,
          durationMs,
        });
        process.stdout.write(`${record}\n`);
      }
    });

    next();
  }
}
