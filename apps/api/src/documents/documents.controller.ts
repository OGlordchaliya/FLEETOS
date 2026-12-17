import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthContext,
  DocumentEntityType,
  DocumentView,
  PermissionCode,
} from '@fleetos/shared-types';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import { RegisterDocumentDto, UploadDocumentDto } from './dto/document.dto';
import { DocumentsService } from './documents.service';

@ApiTags('Documents')
@ApiBearerAuth()
@Controller('documents')
export class DocumentsController {
  constructor(private readonly documentsService: DocumentsService) {}

  @Get()
  @RequirePermissions(PermissionCode.DOCUMENTS_READ)
  @ApiOperation({ summary: 'List tenant documents (never exposes public storage keys)' })
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query('entityType', new ParseEnumPipe(DocumentEntityType, { optional: true }))
    entityType?: DocumentEntityType,
    @Query('entityId', new ParseUUIDPipe({ optional: true })) entityId?: string,
  ): Promise<DocumentView[]> {
    return this.documentsService.list(auth, entityType, entityId);
  }

  @Post()
  @RequirePermissions(PermissionCode.DOCUMENTS_WRITE)
  @ApiOperation({
    summary: 'Legacy metadata-only document registration (deprecated — use POST /documents/upload)',
    deprecated: true,
  })
  async register(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: RegisterDocumentDto,
  ): Promise<DocumentView> {
    return this.documentsService.register(auth, dto);
  }

  @Post('upload')
  @RequirePermissions(PermissionCode.DOCUMENTS_WRITE)
  @ApiOperation({ summary: 'Upload binary document with magic-byte check, private S3/MinIO storage, and fail-closed AV scan' })
  async upload(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: UploadDocumentDto,
  ): Promise<DocumentView> {
    return this.documentsService.upload(auth, dto);
  }

  @Get(':id/download-url')
  @RequirePermissions(PermissionCode.DOCUMENTS_READ)
  @ApiOperation({ summary: 'Issue short-lived pre-signed download URL strictly for CLEAN scanned tenant documents' })
  async getDownloadUrl(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ url: string; expiresAt: string; mimeType: string; title: string }> {
    return this.documentsService.getDownloadUrl(auth, id);
  }

  @Delete(':id')
  @RequirePermissions(PermissionCode.DOCUMENTS_WRITE)
  @ApiOperation({ summary: 'Delete tenant document' })
  async remove(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ deleted: boolean }> {
    return this.documentsService.remove(auth, id);
  }
}
