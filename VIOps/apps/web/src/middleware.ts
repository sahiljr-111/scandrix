import { NextResponse, type NextRequest } from 'next/server';

const SESSION_COOKIE_NAME = 'scandrix_session';

// Both the password page and the TOTP step are reachable without a full
// session: the user has only password creds (no cookie) before /login, and
// only the short-lived scandrix_totp_challenge cookie between the two steps.
const PUBLIC_PATHS = ['/login', '/login/totp'];

/**
 * Routing gate for Phase 1 RBAC. Cheap, presence-only check on the session
 * cookie:
 *   - missing cookie + non-public path → bounce to /login (with `?next=…`)
 *   - present cookie + on /login → bounce home so a logged-in user doesn't
 *     see the form
 *
 * We deliberately do NOT verify the JWT here — middleware runs on the edge
 * and shouldn't import server-only crypto. The cookie is just a hint; the
 * NestJS guard does the real validation on every API request, and the layout
 * also fetches `/auth/me` server-side which 401s back to /login if the
 * cookie is stale or tampered.
 */
export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const hasSession = req.cookies.has(SESSION_COOKIE_NAME);
  const isPublic = PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));

  if (!hasSession && !isPublic) {
    const url = req.nextUrl.clone();
    url.pathname = '/login';
    // Preserve where the user was trying to go so we can bounce them back
    // after a successful login. Strip duplicate `next` if already present.
    url.searchParams.set('next', pathname + req.nextUrl.search);
    return NextResponse.redirect(url);
  }

  if (hasSession && (pathname === '/login' || pathname === '/login/totp')) {
    const url = req.nextUrl.clone();
    url.pathname = '/';
    url.search = '';
    return NextResponse.redirect(url);
  }

  // Surface the pathname to server components so the root layout can gate
  // DEVOPS users without TOTP enrollment at /setup-2fa. Next doesn't expose
  // the requested URL in `headers()` by default; we stamp the request
  // headers (not just the response) so server-side `headers()` sees it.
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set('x-pathname', pathname);
  return NextResponse.next({ request: { headers: requestHeaders } });
}

// Skip static assets, Next internals, and the favicons we placed under
// `public/assets/`. Everything else (every page route) runs through the gate.
export const config = {
  matcher: [
    '/((?!_next/static|_next/image|assets/|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|webmanifest)$).*)',
  ],
};
