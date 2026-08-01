'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AlertTriangle, Loader2, LogIn } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Logo } from '@/components/logo';
import { login } from '@/lib/api-client';

// Next.js requires components calling `useSearchParams()` to be inside a
// Suspense boundary, or the whole route can't be prerendered. The form is
// thin enough that wrapping it inline is simpler than splitting files.
export default function LoginPage() {
  return (
    <Suspense fallback={<LoginShell loading />}>
      <LoginForm />
    </Suspense>
  );
}

function LoginForm() {
  const router = useRouter();
  const search = useSearchParams();
  const nextPath = search.get('next') ?? '/';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const result = await login(email.trim(), password);
      // Phase 3 branches:
      //   - TOTP required → backend set the challenge cookie. Go to /login/totp.
      //   - Enrollment required (DEVOPS without TOTP yet) → session issued,
      //     but we hard-wall to /setup-2fa until they enroll.
      //   - Otherwise → land on the originally-requested page.
      if ('requiresTotp' in result && result.requiresTotp) {
        const params = new URLSearchParams({ next: nextPath });
        window.location.assign(`/login/totp?${params.toString()}`);
        return;
      }
      if ('requiresEnrollment' in result && result.requiresEnrollment) {
        const params = new URLSearchParams({ next: nextPath });
        window.location.assign(`/setup-2fa?${params.toString()}`);
        return;
      }
      window.location.assign(nextPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed.');
      setSubmitting(false);
    }
  }

  return (
    <LoginShell>
      <form onSubmit={onSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            required
            autoFocus
            disabled={submitting}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="password">Password</Label>
          <Input
            id="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
            disabled={submitting}
          />
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <Button
          type="submit"
          variant="gradient"
          size="lg"
          className="w-full"
          disabled={submitting || !email || !password}
        >
          {submitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" /> Signing in…
            </>
          ) : (
            <>
              <LogIn className="h-4 w-4" /> Sign in
            </>
          )}
        </Button>
      </form>
    </LoginShell>
  );
}

function LoginShell({
  children,
  loading,
}: {
  children?: React.ReactNode;
  loading?: boolean;
}) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-6">
      <div className="w-full max-w-sm space-y-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <Logo size={48} />
          <div className="space-y-1">
            <h1 className="text-xl font-semibold tracking-tight">Scandrix</h1>
            <p className="text-xs text-muted-foreground">
              Sign in to access database governance and the query analyzer.
            </p>
          </div>
        </div>

        <Card>
          <CardContent className="p-5">
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading…
              </div>
            ) : (
              children
            )}
          </CardContent>
        </Card>

        <p className="text-center text-[11px] text-muted-foreground">
          Need access? Ask your Scandrix admin to create an account for you.
        </p>
      </div>
    </div>
  );
}
