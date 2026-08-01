import { SetMetadata } from '@nestjs/common';

/**
 * Marks a route as reachable by a DEVOPS user whose TOTP enrollment hasn't
 * been completed. Without this decorator, the TotpEnrollmentGuard will
 * forbid every request from a `role=DEVOPS, totpEnabled=false` session, so
 * the gate is closed-by-default.
 *
 * Apply ONLY to the small set of endpoints the /setup-2fa flow legitimately
 * needs while the user is mid-enrollment:
 *   - GET  /auth/me           (the UI calls this to render anything)
 *   - POST /auth/logout        (let them bail out without enrolling)
 *   - POST /auth/totp/setup    (generates / re-fetches the QR)
 *   - POST /auth/totp/confirm  (finishes enrollment)
 *
 * Public routes (with @Public()) skip the guard entirely; this decorator is
 * specifically for routes that DO require auth but should be reachable
 * during enrollment.
 */
export const ALLOW_PENDING_TOTP_KEY = 'auth.allowPendingTotp';
export const AllowPendingTotp = () => SetMetadata(ALLOW_PENDING_TOTP_KEY, true);
