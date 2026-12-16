import { ArgumentsHost, BadRequestException, Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';

function createHost(
  statusSpy: ReturnType<typeof vi.fn>,
  jsonSpy: ReturnType<typeof vi.fn>,
  url = '/api/v1/auth/login',
  requestId?: string,
): ArgumentsHost {
  return {
    switchToHttp: () => ({
      getResponse: () => ({ status: statusSpy }),
      getRequest: () => ({ method: 'POST', url, ...(requestId ? { requestId } : {}) }),
    }),
  } as unknown as ArgumentsHost;
}

describe('AllExceptionsFilter', () => {
  const filter = new AllExceptionsFilter();

  it('sanitizes unexpected errors in both HTTP responses and server logs (including query strings and URI credentials)', () => {
    const jsonSpy = vi.fn();
    const statusSpy = vi.fn().mockReturnValue({ json: jsonSpy });
    const loggerErrorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    try {
      filter.catch(
        new Error('FATAL: password authentication failed for postgresql://fleetos:top-secret-pw@db.internal:5432/fleetos'),
        createHost(statusSpy, jsonSpy, '/api/v1/auth/login?token=leak-me-not', 'req-corr-12345678'),
      );

      expect(statusSpy).toHaveBeenCalledWith(500);
      expect(jsonSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 'INTERNAL_ERROR',
          message: 'An internal error occurred while processing your request.',
          requestId: 'req-corr-12345678',
        }),
      );
      expect(JSON.stringify(jsonSpy.mock.calls[0])).not.toContain('top-secret-pw');
      const logged = String(loggerErrorSpy.mock.calls[0]?.[0] ?? '');
      expect(logged).toContain('[req-corr-12345678] [POST /api/v1/auth/login] 500:');
      expect(logged).not.toContain('top-secret-pw');
      expect(logged).not.toContain('leak-me-not');
      expect(logged).toContain('***');
    } finally {
      loggerErrorSpy.mockRestore();
    }
  });

  it('maps Prisma P2002 unique violations to 409 CONFLICT', () => {
    const jsonSpy = vi.fn();
    const statusSpy = vi.fn().mockReturnValue({ json: jsonSpy });

    filter.catch({ code: 'P2002' }, createHost(statusSpy, jsonSpy));

    expect(statusSpy).toHaveBeenCalledWith(409);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ code: 'CONFLICT' }));
  });

  it('formats class-validator arrays into VALIDATION_ERROR', () => {
    const jsonSpy = vi.fn();
    const statusSpy = vi.fn().mockReturnValue({ json: jsonSpy });

    filter.catch(new BadRequestException(['email must be an email']), createHost(statusSpy, jsonSpy));

    expect(statusSpy).toHaveBeenCalledWith(400);
    expect(jsonSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'VALIDATION_ERROR',
        details: { validation: ['email must be an email'] },
      }),
    );
  });
});
