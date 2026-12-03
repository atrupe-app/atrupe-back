import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/config/prisma/prisma.module';
import { SystemAdminAuditController } from './system-admin-audit.controller';
import { SystemAdminAuditInterceptor } from './system-admin-audit.interceptor';
import { SystemAdminAuditService } from './system-admin-audit.service';

@Module({
  imports: [PrismaModule],
  controllers: [SystemAdminAuditController],
  providers: [SystemAdminAuditService, SystemAdminAuditInterceptor],
  exports: [SystemAdminAuditService],
})
export class SystemAdminAuditModule {}
