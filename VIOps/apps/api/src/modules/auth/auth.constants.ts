/**
 * Cookie name used to carry the JWT session token. Kept here so the strategy,
 * controller, and any web-side reader (e.g., the Next.js api-client forwarder)
 * stay aligned. Don't rename in flight — every active session would break.
 */
export const SESSION_COOKIE_NAME = 'scandrix_session';

/**
 * Short-lived (5 min) signed cookie issued by /auth/login when the user has
 * TOTP enabled. Carries `{ sub, kind: 'totp_challenge' }`. /auth/login/totp
 * trades this cookie + a valid TOTP code for a full session cookie.
 *
 * Deliberately separate from SESSION_COOKIE_NAME so a stolen challenge cookie
 * can't be used to talk to anything except /auth/login/totp.
 */
export const TOTP_CHALLENGE_COOKIE_NAME = 'scandrix_totp_challenge';
export const TOTP_CHALLENGE_TTL_SECONDS = 5 * 60;
export const TOTP_CHALLENGE_KIND = 'totp_challenge';

/**
 * TOTP issuer name shown in the user's authenticator app. Pinned here so it
 * stays consistent across the QR code and the manual-key fallback string.
 */
export const TOTP_ISSUER = 'Scandrix';
