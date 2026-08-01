import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Space_Grotesk } from 'next/font/google';

import { AppSidebar } from '@/components/app-sidebar';
import { AppTopbar } from '@/components/app-topbar';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Toaster } from '@/components/ui/toast';
import { ApiError, getCurrentUser, type CurrentUserInfo } from '@/lib/api-client';

import '@/styles/globals.css';

type LayoutUser = CurrentUserInfo | null | 'UNAVAILABLE';

const spaceGrotesk = Space_Grotesk({
  subsets: ['latin'],
  variable: '--font-space-grotesk',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Scandrix — DB Governance',
  description: 'AI-Powered Database Governance & Production Safety Platform',
  icons: {
    icon: [
      { url: '/assets/favicons/favicon.ico', sizes: 'any' },
      { url: '/assets/favicons/favicon-16x16.png', sizes: '16x16', type: 'image/png' },
      { url: '/assets/favicons/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
      {
        url: '/assets/favicons/android-chrome-192x192.png',
        sizes: '192x192',
        type: 'image/png',
      },
      {
        url: '/assets/favicons/android-chrome-512x512.png',
        sizes: '512x512',
        type: 'image/png',
      },
    ],
    apple: '/assets/favicons/apple-touch-icon.png',
  },
  manifest: '/assets/favicons/site.webmanifest',
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Resolve the current user once per request. The middleware has already
  // redirected the unauthenticated case to /login, but /login itself still
  // renders through this layout — `getCurrentUser` will 401 there and we
  // fall back to a chrome-less body so the login page lays out cleanly.
  const user = await safeGetUser();

  // Phase 3: DEVOPS must enroll in TOTP before they can use any admin
  // surface. The login flow redirects them on first sign-in, but a stale
  // session (or a user promoted to DEVOPS mid-session) could land on a page
  // without going through /login again — so we enforce it at the layout.
  // /setup-2fa itself is exempt for obvious reasons; /login/* never gets
  // here because middleware bounces logged-in users away.
  //
  // Strict `=== false` on purpose: if /auth/me ever returns a partial
  // payload during an API restart, treating `undefined` as "not enrolled"
  // would bounce a legitimately-enrolled DEVOPS to /setup-2fa and the
  // layout would then 404 itself trying to render. The API guard remains
  // the real wall — this layout check is just a UX nicety.
  if (user && user !== 'UNAVAILABLE' && user.role === 'DEVOPS' && user.totpEnabled === false) {
    const path = headers().get('x-pathname') ?? headers().get('next-url') ?? '';
    if (!path.startsWith('/setup-2fa')) {
      redirect('/setup-2fa');
    }
  }

  const pathname = headers().get('x-pathname') ?? headers().get('next-url') ?? '/';
  const isAuthRoute = pathname.startsWith('/login');
  const isSetupRoute = pathname.startsWith('/setup-2fa');

  if (user === 'UNAVAILABLE') {
    if (isAuthRoute) {
      return children;
    }

    return (
      <html
        lang="en"
        suppressHydrationWarning
        className={spaceGrotesk.variable}
      >
        <body className="min-h-screen bg-background text-foreground">
          <div className="flex min-h-screen items-start">
            <aside className="sticky top-0 flex h-screen w-64 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground">
              <div className="flex h-16 items-center gap-2.5 border-b border-sidebar-border px-5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary font-semibold">
                  V
                </div>
                <div className="flex flex-col">
                  <span className="text-sm font-semibold leading-tight">Scandrix</span>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    Backend unavailable
                  </span>
                </div>
              </div>

              <div className="flex flex-1 flex-col gap-4 px-4 py-6">
                <Card className="border-destructive/30 bg-destructive/5 text-sidebar-foreground">
                  <CardHeader className="space-y-2 pb-3">
                    <CardTitle className="text-base">Connection issue</CardTitle>
                    <CardDescription>
                      The API or worker is temporarily unavailable. The app shell is still loaded
                      so you can retry without losing context.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <Button asChild className="w-full">
                      <Link href={pathname}>Retry page</Link>
                    </Button>
                    <p className="text-xs text-muted-foreground">
                      If this continues, check the API, worker, Redis, and database processes.
                    </p>
                  </CardContent>
                </Card>
              </div>
            </aside>

            <div className="flex min-h-screen flex-1 flex-col overflow-x-hidden">
              <header className="flex h-16 items-center justify-between gap-4 border-b border-border/70 bg-background/85 px-6 backdrop-blur-md">
                <div className="flex items-center gap-3">
                  <h2 className="text-sm font-semibold text-muted-foreground">{isSetupRoute ? 'Set up 2FA' : 'Service unavailable'}</h2>
                </div>
                <Button asChild variant="outline" size="sm">
                  <Link href={pathname}>Refresh</Link>
                </Button>
              </header>
              <main className="flex-1 px-6 py-6 lg:px-8 lg:py-8">{children}</main>
            </div>
          </div>
          <Toaster />
        </body>
      </html>
    );
  }

  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={spaceGrotesk.variable}
    >
      <head>
        {/* No-flash dark-mode hydration. Runs before React mounts; reads the
            saved choice (or system pref on first visit) and sets the .dark
            class on <html> so the first paint is already in the right theme.
            Paired with the client-side <ThemeToggle/> in the topbar. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem('scandrix:theme');if(!t){t=window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';}var e=document.documentElement;if(t==='dark'){e.classList.add('dark');e.style.colorScheme='dark';}else{e.classList.remove('dark');e.style.colorScheme='light';}}catch(_){}})();`,
          }}
        />
      </head>
      <body className="min-h-screen bg-background text-foreground">
        {user ? (
          <div className="flex min-h-screen items-start">
            <AppSidebar user={user} />

            <div className="flex min-h-screen flex-1 flex-col overflow-x-hidden">
              <AppTopbar user={user} />

              <main className="flex-1 px-6 py-6 lg:px-8 lg:py-8">
                {children}
              </main>
            </div>
          </div>
        ) : (
          // No session yet (login page, expired cookie pre-middleware refresh,
          // etc.). Just render children; the login page brings its own layout.
          children
        )}
        <Toaster />
      </body>
    </html>
  );
}

async function safeGetUser(): Promise<LayoutUser> {
  try {
    return await getCurrentUser();
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      // Any auth failure means the user is effectively logged out.
      return null;
    }
    // Temporary backend or network failure. Return a sentinel so the layout
    // can render a degraded but visible shell instead of going blank.
    return 'UNAVAILABLE';
  }
}
