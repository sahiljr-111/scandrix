import { Global, Module } from '@nestjs/common';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';

/**
 * @Global so AuditService can be injected anywhere without each feature module
 * having to import it. The controller is registered here so /audit/* lands on
 * the same path prefix as the rest of the API.
 */
@Global()
@Module({
  controllers: [AuditController],
  providers: [AuditService],
  exports: [AuditService],
})
export class AuditModule {}
