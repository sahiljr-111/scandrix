import { Injectable, type ExecutionContext } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';
import type { CurrentUser } from '../../modules/auth/decorators/current-user.decorator';

/**
 * Throttler keyed by user-id when a session is present, falling back to
 * client IP for unauthenticated requests (e.g. /auth/login).
 *
 * Why: in our deployment ~25 developers share a single corporate NAT IP.
 * IP-based throttling would let one runaway developer (or a bad client-side
 * loop) exhaust the bucket and lock out the whole team. Keying by user-id
 * after auth scopes the limit to the actual offender.
 *
 * Login + TOTP-verify routes still key by IP — they fire before req.user
 * exists, and a per-IP cap is the right brute-force defense there.
 */
@Injectable()
export class PerUserThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Request): Promise<string> {
    const user = (req as Request & { user?: CurrentUser }).user;
    if (user?.id) return `user:${user.id}`;
    return `ip:${this.resolveIp(req)}`;
  }

  private resolveIp(req: Request): string {
    // x-forwarded-for can be a comma-joined chain; first hop is the
    // original client.
    const xff = req.headers['x-forwarded-for'];
    const first = Array.isArray(xff) ? xff[0] : xff?.split(',')[0]?.trim();
    return first || req.ip || req.socket?.remoteAddress || 'unknown';
  }
}
