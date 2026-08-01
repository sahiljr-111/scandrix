import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { UserRole } from '@scandrix/db';

/**
 * The shape attached to `req.user` after JwtStrategy.validate(). Services use
 * `@CurrentUser()` to receive this payload without reaching into request
 * internals. Kept narrow on purpose: id + email + role is all we need today,
 * and pushing more onto the JWT payload bloats every cookie round-trip.
 */
export interface CurrentUser {
  id: string;
  email: string;
  role: UserRole;
  // Phase 3: stamped by JwtStrategy on every request. The
  // TotpEnrollmentGuard reads this to decide whether a DEVOPS user is still
  // mid-enrollment and should be locked out of everything except the
  // enrollment endpoints themselves.
  totpEnabled: boolean;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): CurrentUser | undefined => {
    const req = ctx.switchToHttp().getRequest<{ user?: CurrentUser }>();
    return req.user;
  },
);
