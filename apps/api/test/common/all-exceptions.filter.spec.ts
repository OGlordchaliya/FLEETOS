import { ArgumentsHost, BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';

function createHost(statusSpy: ReturnType<typeof vi.fn>, jsonSpy: ReturnType<typeof vi.fn>): ArgumentsHost {
  return {
    switchToHttp: () => ({
      getResponse: () => ({ status: statusSpy }),
      getRequest: () => ({ method: 'POST', url: '/api/v1/auth/login' }),
    }),
  } as unknown as ArgumentsHost;
}

describe('AllExceptionsFilter', () => {
  const filter = new AllExceptionsFilter();

  it('sanitizes unexpected errors without leaking internal messages or stack traces', () => {
    const jsonSpy = vi.fn();
    const statusSpy = vi.fn().mockReturnValue({ json: jsonSpy });

    filter.catch(new Error('FATAL: password authentication failed for postgres://secret'), createHost(statusSpy, jsonSpy));

    expect(statusSpy).toHaveBeenCalledWith(500);
    expect(jsonSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'INTERNAL_ERROR',
        message: 'An internal error occurred while processing your request.',
      }),
    );
    expect(JSON.stringify(jsonSpy.mock.calls[0])).not.toContain('postgres://secret');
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
