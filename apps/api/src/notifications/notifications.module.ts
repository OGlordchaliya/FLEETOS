import { Module } from '@nestjs/common';
import { MailerService } from './mailer.service';
import { NotificationPreferencesService } from './notification-preferences.service';
import { NotificationsController } from './notifications.controller';

@Module({
  controllers: [NotificationsController],
  providers: [MailerService, NotificationPreferencesService],
  exports: [MailerService, NotificationPreferencesService],
})
export class NotificationsModule {}
