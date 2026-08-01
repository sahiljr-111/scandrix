import { Controller, Get, Query } from '@nestjs/common';
import { Roles } from '../auth/decorators/roles.decorator';
import { AuditService } from './audit.service';

/**
 * DEVOPS-only. Surfaces the append-only `audit_log` for review. Read-only —
 * there's no edit/delete endpoint anywhere in the codebase.
 */
@Controller('audit')
@Roles('DEVOPS')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  async list(
    @Query('take') takeRaw?: string,
    @Query('action') action?: string,
    @Query('actorId') actorId?: string,
  ) {
    const take = takeRaw ? Number(takeRaw) : undefined;
    const entries = await this.audit.list({
      take: Number.isFinite(take) ? (take as number) : undefined,
      action: action || undefined,
      actorId: actorId || undefined,
    });
    return {
      entries: entries.map((e) => ({
        id: e.id,
        action: e.action,
        actor: e.actor
          ? {
              id: e.actor.id,
              email: e.actor.email,
              displayName: e.actor.displayName,
              role: e.actor.role,
            }
          : null,
        actorEmail: e.actorEmail,
        subjectType: e.subjectType,
        subjectId: e.subjectId,
        payload: e.payload,
        ip: e.ip,
        userAgent: e.userAgent,
        createdAt: e.createdAt.toISOString(),
      })),
    };
  }
}
