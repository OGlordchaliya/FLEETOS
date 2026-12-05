import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { EncryptionService } from '../common/crypto/encryption.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { TenantContextGuard } from './guards/tenant-context.guard';
import { PermissionsGuard } from './guards/permissions.guard';

@Global()
@Module({
  imports: [JwtModule.register({})],
  providers: [
    EncryptionService,
    JwtAuthGuard,
    TenantContextGuard,
    PermissionsGuard,
  ],
  exports: [
    JwtModule,
    EncryptionService,
    JwtAuthGuard,
    TenantContextGuard,
    PermissionsGuard,
  ],
})
export class SecurityModule {}
