import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { ApiError, ApiErrorCode } from '@fleetos/shared-types';
import type { Request, Response } from 'express';
import { sanitizeConnectionErrorMessage } from '../../queues/queue.config';

interface PrismaKnownErrorLike {
  code?: string;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request & { requestId?: string }>();
    const requestId = typeof request.requestId === 'string' ? request.requestId : undefined;

    const { status, payload } = this.normalizeException(exception, requestId);

    if (status >= 500) {
      const safePath = (request.url ?? '').split(/[?#]/)[0] || '/';
      const safeMsg = sanitizeConnectionErrorMessage(exception);
      const reqTag = requestId ? `[${requestId}] ` : '';
      this.logger.error(`${reqTag}[${request.method} ${safePath}] ${status}: ${safeMsg}`);
    }

    response.status(status).json(payload);
  }

  private normalizeException(
    exception: unknown,
    requestId?: string,
  ): { status: number; payload: ApiError & { requestId?: string } } {
    const timestamp = new Date().toISOString();
    const reqMeta = requestId ? { requestId } : {};

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const raw = exception.getResponse();

      let message = exception.message;
      let code = this.mapStatusToCode(status);
      let details: Record<string, string[]> | undefined;

      if (typeof raw === 'object' && raw !== null) {
        const record = raw as Record<string, unknown>;
        if (typeof record['code'] === 'string') {
          code = record['code'] as ApiErrorCode;
        }
        if (Array.isArray(record['message'])) {
          const messages = record['message'].filter((item): item is string => typeof item === 'string');
          message = 'Request validation failed';
          code = 'VALIDATION_ERROR';
          details = { validation: messages };
        } else if (typeof record['message'] === 'string') {
          message = record['message'];
        }
      }

      return {
        status,
        payload: {
          code,
          message,
          ...(details ? { details } : {}),
          ...reqMeta,
          timestamp,
        },
      };
    }

    const prismaCode = (exception as PrismaKnownErrorLike | null)?.code;
    if (prismaCode === 'P2002') {
      return {
        status: HttpStatus.CONFLICT,
        payload: {
          code: 'CONFLICT',
          message: 'A record with that unique value already exists.',
          ...reqMeta,
          timestamp,
        },
      };
    }
    if (prismaCode === 'P2025') {
      return {
        status: HttpStatus.NOT_FOUND,
        payload: {
          code: 'NOT_FOUND',
          message: 'Requested record was not found.',
          ...reqMeta,
          timestamp,
        },
      };
    }

    // Never expose internal stack traces, SQL errors, or credentials to clients.
    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      payload: {
        code: 'INTERNAL_ERROR',
        message: 'An internal error occurred while processing your request.',
        ...reqMeta,
        timestamp,
      },
    };
  }

  private mapStatusToCode(status: number): ApiErrorCode {
    switch (status) {
      case HttpStatus.BAD_REQUEST:
        return 'BAD_REQUEST';
      case HttpStatus.UNAUTHORIZED:
        return 'UNAUTHORIZED';
      case HttpStatus.FORBIDDEN:
        return 'FORBIDDEN';
      case HttpStatus.NOT_FOUND:
        return 'NOT_FOUND';
      case HttpStatus.CONFLICT:
        return 'CONFLICT';
      case HttpStatus.TOO_MANY_REQUESTS:
        return 'RATE_LIMITED';
      case HttpStatus.SERVICE_UNAVAILABLE:
        return 'SERVICE_UNAVAILABLE';
      default:
        return 'INTERNAL_ERROR';
    }
  }
}
