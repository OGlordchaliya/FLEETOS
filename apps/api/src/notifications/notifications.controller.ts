import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsEnum } from 'class-validator';
import { AlertPriority, type AuthContext } from '@fleetos/shared-types';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { NotificationPreferencesService, type NotificationPreferenceView } from './notification-preferences.service';

export class UpdateNotificationPreferencesDto {
  @IsBoolean()
  inAppEnabled!: boolean;

  @IsBoolean()
  emailEnabled!: boolean;

  @IsBoolean()
  pushEnabled!: boolean;

  @IsEnum(AlertPriority)
  minPriority!: AlertPriority;
}

@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly prefsService: NotificationPreferencesService) {}

  @Get('preferences')
  @ApiOperation({ summary: 'Read current user notification channel preferences within active tenant' })
  async getPreferences(@CurrentAuth() auth: AuthContext): Promise<NotificationPreferenceView> {
    return this.prefsService.getPreferences(auth);
  }

  @Put('preferences')
  @ApiOperation({ summary: 'Update current user notification channel preferences within active tenant' })
  async updatePreferences(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: UpdateNotificationPreferencesDto,
  ): Promise<NotificationPreferenceView> {
    return this.prefsService.updatePreferences(auth, dto);
  }
}
