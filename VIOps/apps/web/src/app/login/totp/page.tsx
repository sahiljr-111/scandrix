'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AlertTriangle, Loader2, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Logo } from '@/components/logo';
import { loginTotp } from '@/lib/api-client';

/**
 * Step 2 of the TOTP login flow. The challenge cookie (scandrix_totp_challenge)
 * was set on /auth/login; this page just collects the 6-digit code and POSTs
 * to /auth/login/totp. On success, the server clears the challenge cookie
 * and sets the real session cookie — we then full-navigate to `next`.
 *
 * If the cookie has expired (5 min TTL), the backend returns a 400 with a
 * message asking the user to sign in again; we surface that and offer a
 * "back to sign-in" affordance.
 */
export default function LoginTotpPage() {
  return (
    <Suspense fallback={<Shell loading />}>
      <Form />
    </Suspense>
  );
}

function Form() {
  const router = useRouter();
  const search = useSearchParams();
  const nextPath = search.get('next') ?? '/';
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (code.length !== 6 || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await loginTotp(code);
      window.location.assign(nextPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
      setSubmitting(false);
      // Clear the box so retries don't accidentally reuse a stale code.
      setCode('');
      inputRef.current?.focus();
    }
  }

  return (
    <Shell>
      <form onSubmit={onSubmit} className="space-y-4">
        <div className="flex items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5 text-xs text-primary">
          <ShieldCheck className="h-4 w-4 shrink-0" />
          <span>Open your authenticator app and enter the 6-digit code.</span>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="code">Verification code</Label>
          <Input
            id="code"
            ref={inputRef}
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            disabled={submitting}
            placeholder="123456"
            className="text-center text-lg tracking-[0.5em]"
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
          disabled={submitting || code.length !== 6}
        >
          {submitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" /> Verifying…
            </>
          ) : (
            <>
              <ShieldCheck className="h-4 w-4" /> Verify
            </>
          )}
        </Button>

        <button
          type="button"
          onClick={() => router.push(`/login?next=${encodeURIComponent(nextPath)}`)}
          className="block w-full text-center text-[11px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          Sign in with a different account
        </button>
      </form>
    </Shell>
  );
}

function Shell({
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
            <h1 className="text-xl font-semibold tracking-tight">Two-factor authentication</h1>
            <p className="text-xs text-muted-foreground">
              Required for DEVOPS accounts.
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
      </div>
    </div>
  );
}
