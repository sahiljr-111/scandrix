import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { UserRole } from '@scandrix/db';
import { ROLES_KEY } from '../decorators/roles.decorator';
import type { CurrentUser } from '../decorators/current-user.decorator';

/**
 * Runs AFTER the global JwtAuthGuard, so `req.user` is populated. Enforces
 * `@Roles('DEVOPS', ...)` metadata. If no `@Roles()` was declared, allows
 * the request through — role gating is opt-in per route.
 *
 * Phase 1 has exactly one consumer: the SQL execute endpoint. Adding more
 * `@Roles()` annotations elsewhere doesn't require changes here.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<UserRole[] | undefined>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!required || required.length === 0) return true;

    const req = context.switchToHttp().getRequest<{ user?: CurrentUser }>();
    const user = req.user;
    if (!user) {
      // Shouldn't happen — JwtAuthGuard runs first — but defend in depth.
      throw new ForbiddenException('Not authenticated.');
    }
    if (!required.includes(user.role)) {
      throw new ForbiddenException(
        `This action requires one of: ${required.join(', ')}.`,
      );
    }
    return true;
  }
}
