import { Module } from '@nestjs/common';
import { AuditController } from './audit-controller.js';
import { EditLeaseConnection } from './leases.js';
import { NotificationController } from './notifications-controller.js';
import { UiAccountController } from './ui-profile-controller.js';

/** Cross-domain HTTP surfaces, and the edit lease connection that closes with the application. */
@Module({ controllers: [AuditController, NotificationController, UiAccountController], providers: [EditLeaseConnection] })
export class PlatformHttpModule {}
