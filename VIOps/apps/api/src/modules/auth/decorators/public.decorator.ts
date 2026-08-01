import { SetMetadata } from '@nestjs/common';

/**
 * Opt-out marker for the global `JwtAuthGuard`. Routes annotated with
 * `@Public()` skip the auth check entirely.
 *
 * Keep this list tight — every Public route is an attack surface. Today:
 *   - POST /auth/login         (no other way to obtain a session)
 *   - POST /webhooks/github    (GitHub signs the request; auth is HMAC, not JWT)
 *   - GET  /health             (load balancer probe)
 */
export const IS_PUBLIC_KEY = 'auth.isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
