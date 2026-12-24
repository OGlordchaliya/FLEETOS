import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type {
  AuthContext,
  LoginOutcome,
  MfaSetupResponse,
  UserSessionView,
} from '@fleetos/shared-types';
import type { Request, Response } from 'express';
import { SensitiveAuthThrottle } from '../common/throttle/fleetos-throttler.guard';
import { getSecurityConfig } from '../common/config/security.config';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { Public } from '../security/decorators/public.decorator';
import { AuthMeResponse, AuthService, RequestClientMeta } from './auth.service';
import {
  LoginDto,
  MfaVerifyDto,
  PasswordResetConfirmDto,
  PasswordResetRequestDto,
  RefreshDto,
  RegisterDto,
  VerifyEmailConfirmDto,
} from './dto/auth.dto';

const REFRESH_COOKIE_NAME = 'fleetos_refresh';

function extractClientMeta(req: Request): RequestClientMeta {
  return {
    ipAddress: req.ip ?? null,
    userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
  };
}

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post('register')
  @SensitiveAuthThrottle()
  @Throttle({ default: { limit: 5, ttl: 60_000, blockDuration: 60_000 } })
  @ApiOperation({ summary: 'Register a new user and initial organization' })
  async register(
    @Body() dto: RegisterDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginOutcome> {
    const outcome = await this.authService.register(dto, extractClientMeta(req));
    if (outcome.status === 'AUTHENTICATED') {
      this.setRefreshCookie(res, outcome.refreshToken);
    }
    return outcome;
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @SensitiveAuthThrottle()
  @Throttle({ default: { limit: 10, ttl: 60_000, blockDuration: 60_000 } })
  @ApiOperation({ summary: 'Authenticate user and issue tenant-scoped session tokens' })
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginOutcome> {
    const outcome = await this.authService.login(dto, extractClientMeta(req));
    if (outcome.status === 'AUTHENTICATED') {
      this.setRefreshCookie(res, outcome.refreshToken);
    }
    return outcome;
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @SensitiveAuthThrottle()
  @Throttle({ default: { limit: 20, ttl: 60_000, blockDuration: 60_000 } })
  @ApiOperation({ summary: 'Rotate refresh token and issue a fresh access token' })
  async refresh(
    @Body() dto: RefreshDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginOutcome> {
    const cookieToken =
      typeof req.cookies?.[REFRESH_COOKIE_NAME] === 'string'
        ? req.cookies[REFRESH_COOKIE_NAME]
        : '';
    const token = dto.refreshToken?.trim() || cookieToken;
    const outcome = await this.authService.refresh(token, extractClientMeta(req));
    if (outcome.status === 'AUTHENTICATED') {
      this.setRefreshCookie(res, outcome.refreshToken);
    }
    return outcome;
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke current user session and clear refresh cookie' })
  async logout(
    @CurrentAuth() auth: AuthContext,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.authService.logout(auth, extractClientMeta(req));
    this.clearRefreshCookie(res);
  }

  @Post('logout-all')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke all active sessions for the authenticated user across all devices' })
  async logoutAll(
    @CurrentAuth() auth: AuthContext,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ revokedCount: number }> {
    const result = await this.authService.logoutAll(auth, extractClientMeta(req));
    this.clearRefreshCookie(res);
    return result;
  }

  @Get('sessions')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List active sessions belonging strictly to the authenticated user' })
  async listSessions(@CurrentAuth() auth: AuthContext): Promise<UserSessionView[]> {
    return this.authService.listSessions(auth);
  }

  @Delete('sessions/:sessionId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke a single active session belonging to the authenticated user' })
  async revokeSession(
    @CurrentAuth() auth: AuthContext,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ revoked: boolean }> {
    const result = await this.authService.revokeSessionById(auth, sessionId, extractClientMeta(req));
    if (result.revoked && sessionId === auth.sessionId) {
      this.clearRefreshCookie(res);
    }
    return result;
  }

  @Post('mfa/setup')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Generate encrypted TOTP secret for multi-factor authentication' })
  async setupMfa(@CurrentAuth() auth: AuthContext): Promise<MfaSetupResponse> {
    return this.authService.setupMfa(auth);
  }

  @Post('mfa/enable')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Verify TOTP code and enable MFA on account' })
  async enableMfa(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: MfaVerifyDto,
    @Req() req: Request,
  ): Promise<{ mfaEnabled: boolean }> {
    return this.authService.enableMfa(auth, dto.totpCode, extractClientMeta(req));
  }

  @Get('me')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Return authenticated user, active organization, and RBAC permissions' })
  async getMe(@CurrentAuth() auth: AuthContext): Promise<AuthMeResponse> {
    return this.authService.getMe(auth);
  }

  @Post('email/verify/request')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @SensitiveAuthThrottle()
  @Throttle({ default: { limit: 5, ttl: 60_000, blockDuration: 60_000 } })
  @ApiOperation({ summary: 'Request email verification token for current user' })
  async requestEmailVerification(
    @CurrentAuth() auth: AuthContext,
    @Req() req: Request,
  ): Promise<{ issued: boolean }> {
    return this.authService.requestEmailVerification(auth, extractClientMeta(req));
  }

  @Public()
  @Post('email/verify/confirm')
  @HttpCode(HttpStatus.OK)
  @SensitiveAuthThrottle()
  @Throttle({ default: { limit: 10, ttl: 60_000, blockDuration: 60_000 } })
  @ApiOperation({ summary: 'Confirm email address using single-use verification token' })
  async confirmEmailVerification(
    @Body() dto: VerifyEmailConfirmDto,
    @Req() req: Request,
  ): Promise<{ verified: boolean }> {
    return this.authService.confirmEmailVerification(dto.token, extractClientMeta(req));
  }

  @Public()
  @Post('password-reset/request')
  @HttpCode(HttpStatus.OK)
  @SensitiveAuthThrottle()
  @Throttle({ default: { limit: 5, ttl: 60_000, blockDuration: 60_000 } })
  @ApiOperation({ summary: 'Request password reset token (non-enumerating)' })
  async requestPasswordReset(
    @Body() dto: PasswordResetRequestDto,
    @Req() req: Request,
  ): Promise<{ accepted: boolean }> {
    return this.authService.requestPasswordReset(dto.email, extractClientMeta(req));
  }

  @Public()
  @Post('password-reset/confirm')
  @HttpCode(HttpStatus.OK)
  @SensitiveAuthThrottle()
  @Throttle({ default: { limit: 5, ttl: 60_000, blockDuration: 60_000 } })
  @ApiOperation({ summary: 'Reset password using single-use token and revoke active sessions' })
  async confirmPasswordReset(
    @Body() dto: PasswordResetConfirmDto,
    @Req() req: Request,
  ): Promise<{ reset: boolean }> {
    return this.authService.confirmPasswordReset(
      dto.token,
      dto.newPassword,
      extractClientMeta(req),
    );
  }

  private setRefreshCookie(res: Response, refreshToken: string): void {
    const security = getSecurityConfig();
    res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
      httpOnly: true,
      secure: security.cookieSecure,
      sameSite: 'lax',
      path: '/api/v1/auth',
      maxAge: security.jwtRefreshTtlDays * 86400 * 1000,
    });
  }

  private clearRefreshCookie(res: Response): void {
    const security = getSecurityConfig();
    res.clearCookie(REFRESH_COOKIE_NAME, {
      httpOnly: true,
      secure: security.cookieSecure,
      sameSite: 'lax',
      path: '/api/v1/auth',
    });
  }
}
