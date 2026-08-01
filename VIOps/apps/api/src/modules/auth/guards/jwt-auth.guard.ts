import { ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

/**
 * Global JWT auth guard. Registered via `APP_GUARD` in `app.module.ts` so
 * every endpoint is closed-by-default. Routes annotated with `@Public()`
 * skip the auth check (login, GitHub webhook, health probe).
 *
 * The actual JWT extraction + DB user lookup is done by `JwtStrategy`. This
 * guard is just the plumbing that decides whether to invoke it.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;
    return super.canActivate(context);
  }
}
