import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ALLOW_PENDING_TOTP_KEY } from '../decorators/allow-pending-totp.decorator';
import type { CurrentUser } from '../decorators/current-user.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

/**
 * Enforces "DEVOPS must complete TOTP enrollment before touching anything
 * else". Runs AFTER JwtAuthGuard (so req.user is populated) and BEFORE
 * RolesGuard (no point checking role gates on requests we're about to
 * reject anyway).
 *
 * Decision tree:
 *   - Public route (@Public)               → allow (no session expected).
 *   - No req.user                           → allow (let other guards 401).
 *   - role !== 'DEVOPS' or totpEnabled      → allow.
 *   - Route opted in via @AllowPendingTotp  → allow.
 *   - Otherwise                             → 403 Forbidden.
 *
 * The 403 message is intentionally explicit so a curl user sees why the
 * call was rejected instead of guessing. The UI already redirects to
 * /setup-2fa via the root layout — this guard closes the API-direct hole.
 */
@Injectable()
export class TotpEnrollmentGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<{ user?: CurrentUser }>();
    const user = req.user;
    if (!user) return true;

    // NORMAL users have no TOTP requirement. DEVOPS users with TOTP already
    // enabled have nothing to do — they pass.
    if (user.role !== 'DEVOPS' || user.totpEnabled) return true;

    const allowed = this.reflector.getAllAndOverride<boolean>(
      ALLOW_PENDING_TOTP_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (allowed) return true;

    throw new ForbiddenException(
      'TOTP enrollment required. Complete setup at /setup-2fa before using this endpoint.',
    );
  }
}
