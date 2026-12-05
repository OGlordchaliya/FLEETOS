import type { AuthContext } from '@fleetos/shared-types';
import type { Request } from 'express';

export interface VerifiedJwtClaims {
  sub: string;
  sid: string;
  orgId: string;
  email: string;
  isSuperAdmin: boolean;
  tokenType: 'access';
}

export interface AuthenticatedExpressRequest extends Request {
  jwtClaims?: VerifiedJwtClaims;
  auth?: AuthContext;
}
