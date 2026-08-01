import { SetMetadata } from '@nestjs/common';
import type { UserRole } from '@scandrix/db';

/**
 * Restricts a route to one or more roles. Enforced by `RolesGuard` (which
 * runs after the global JWT guard, so `req.user` is always populated by
 * the time we check).
 *
 * Phase 1 ships exactly one usage:
 *   @Roles('DEVOPS')
 *   on POST /query-analyzer/assessments/:id/execute
 *
 * That single gate delivers the headline safety goal: no non-DEVOPS user
 * can reach the path that enqueues SQL to a real database.
 */
export const ROLES_KEY = 'auth.roles';
export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES_KEY, roles);
