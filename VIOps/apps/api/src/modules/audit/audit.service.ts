import { Injectable, Logger } from '@nestjs/common';
import type { Request } from 'express';
import { PrismaService } from '../../common/prisma/prisma.service';

/**
 * Stable machine codes for audit events. Adding a new event = add a string to
 * this union. We deliberately don't use a Prisma enum here: rolling out a new
 * event type shouldn't require a schema push. `audit_log.action` is VarChar(64).
 */
export type AuditAction =
  | 'LOGIN_SUCCESS'
  | 'LOGIN_FAILURE'
  | 'LOGOUT'
  | 'TOTP_ENROLL_STARTED'
  | 'TOTP_ENABLED'
  | 'TOTP_DISABLED'
  | 'TOTP_RESET_BY_ADMIN'
  | 'USER_CREATED'
  | 'USER_DEACTIVATED'
  | 'USER_REACTIVATED'
  | 'USER_PASSWORD_RESET'
  | 'USER_PROFILE_UPDATED'
  | 'ROLE_CHANGED'
  | 'REPO_ASSIGNED'
  | 'REPO_UNASSIGNED'
  | 'REPO_CREATED'
  | 'REPO_DELETED'
  | 'DB_CREATED'
  | 'DB_UPDATED'
  | 'DB_DELETED'
  | 'DB_ATTACHED'
  | 'DB_DETACHED'
  | 'EXECUTION_SUBMITTED'
  | 'EXECUTION_APPROVED'
  | 'EXECUTION_REJECTED'
  | 'EXECUTION_RAN';

export interface AuditEvent {
  action: AuditAction;
  actorId?: string | null;
  actorEmail?: string | null;
  subjectType?: 'USER' | 'REPO' | 'DATABASE' | 'EXECUTION' | 'AUTH';
  subjectId?: string | null;
  payload?: Record<string, unknown>;
  req?: Pick<Request, 'headers' | 'ip' | 'socket'>;
}

/**
 * Append-only writer for `audit_log`. Calls are fire-and-forget by default —
 * we never want an audit-write failure to break the user-facing action.
 * Errors are logged at warn level so they're visible without paging anyone.
 *
 * `req` is optional but recommended for any user-initiated action so we can
 * capture the originating IP + UA without the caller having to plumb them
 * through every layer.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(event: AuditEvent): Promise<void> {
    try {
      const { ip, userAgent } = this.extractRequestMeta(event.req);
      await this.prisma.auditLogEntry.create({
        data: {
          action: event.action,
          actorId: event.actorId ?? null,
          actorEmail: event.actorEmail?.toLowerCase() ?? null,
          subjectType: event.subjectType ?? null,
          subjectId: event.subjectId ?? null,
          payload: (event.payload as object | undefined) ?? undefined,
          ip,
          userAgent,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Failed to write audit entry [${event.action}]: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * List recent entries with optional filters. DEVOPS-only at the controller
   * layer — kept here for the /audit page. Returns newest first.
   */
  async list(opts: { take?: number; action?: string; actorId?: string } = {}) {
    const take = Math.min(Math.max(opts.take ?? 100, 1), 500);
    return this.prisma.auditLogEntry.findMany({
      take,
      orderBy: { createdAt: 'desc' },
      where: {
        action: opts.action ?? undefined,
        actorId: opts.actorId ?? undefined,
      },
      include: {
        actor: { select: { id: true, email: true, displayName: true, role: true } },
      },
    });
  }

  private extractRequestMeta(
    req?: AuditEvent['req'],
  ): { ip: string | null; userAgent: string | null } {
    if (!req) return { ip: null, userAgent: null };
    // `x-forwarded-for` may be a list; first hop is the original client.
    const xff = req.headers?.['x-forwarded-for'];
    const fromXff = Array.isArray(xff) ? xff[0] : xff?.split(',')[0]?.trim();
    const fallback = req.ip ?? req.socket?.remoteAddress ?? null;
    const ua = req.headers?.['user-agent'];
    return {
      ip: (fromXff || fallback || null)?.toString() ?? null,
      userAgent: Array.isArray(ua) ? ua[0] : (ua ?? null),
    };
  }
}
