'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  AlertTriangle,
  Check,
  Copy,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Logo } from '@/components/logo';
import { confirmTotpSetup, startTotpSetup } from '@/lib/api-client';

/**
 * TOTP enrollment. Two phases visible to the user:
 *   1. Scan the QR / copy the manual key into their authenticator app.
 *   2. Type the 6-digit code from the app to confirm the secret.
 *
 * Both phases share a single page so the user doesn't lose the secret on a
 * route change. The provisional secret is persisted server-side (totpEnabled=
 * false) on startTotpSetup, so a page refresh during step 2 doesn't blow it
 * away — they just re-fetch the same QR.
 */
export default function SetupTwoFactorPage() {
  return (
    <Suspense fallback={<Shell loading />}>
      <Body />
    </Suspense>
  );
}

function Body() {
  const search = useSearchParams();
  const nextPath = search.get('next') ?? '/';
  const [enrollment, setEnrollment] = useState<{
    otpauthUrl: string;
    qrCodeDataUrl: string;
  } | null>(null);
  const [loadingEnrollment, setLoadingEnrollment] = useState(true);
  const [enrollmentError, setEnrollmentError] = useState<string | null>(null);

  const [code, setCode] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [secretCopied, setSecretCopied] = useState(false);
  const codeRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const data = await startTotpSetup();
        if (!cancelled) setEnrollment(data);
      } catch (err) {
        if (!cancelled) {
          setEnrollmentError(err instanceof Error ? err.message : 'Setup failed.');
        }
      } finally {
        if (!cancelled) setLoadingEnrollment(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Pull the bare secret out of the otpauth URL so the user can type it
  // manually if their authenticator can't scan the QR (rare, but happens
  // with iOS lock-screen widgets etc.).
  const manualKey = enrollment ? parseOtpauthSecret(enrollment.otpauthUrl) : null;

  async function onConfirm(e: React.FormEvent) {
    e.preventDefault();
    if (code.length !== 6 || confirming) return;
    setConfirming(true);
    setConfirmError(null);
    try {
      await confirmTotpSetup(code);
      // Hard navigation so the next page's server components see the new
      // totpEnabled state on /auth/me.
      window.location.assign(nextPath);
    } catch (err) {
      setConfirmError(err instanceof Error ? err.message : 'Verification failed.');
      setConfirming(false);
      setCode('');
      codeRef.current?.focus();
    }
  }

  async function copySecret() {
    if (!manualKey) return;
    try {
      await navigator.clipboard.writeText(manualKey);
      setSecretCopied(true);
      setTimeout(() => setSecretCopied(false), 1500);
    } catch {
      // Clipboard API can fail in non-secure origins; silently no-op.
    }
  }

  if (loadingEnrollment) return <Shell loading />;

  if (enrollmentError || !enrollment) {
    return (
      <Shell>
        <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{enrollmentError ?? 'Could not start TOTP setup.'}</span>
        </div>
      </Shell>
    );
  }

  return (
    <Shell>
      <div className="space-y-5">
        <div className="space-y-1">
          <h2 className="text-sm font-semibold">1. Add Scandrix to your authenticator</h2>
          <p className="text-xs text-muted-foreground">
            Open Google Authenticator, 1Password, Authy, or your password manager and scan
            this QR code.
          </p>
        </div>

        <div className="flex justify-center">
          {/* QR is a data URL we got from the API — safe to render via <img>. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={enrollment.qrCodeDataUrl}
            alt="TOTP QR code"
            className="h-48 w-48 rounded-lg border border-border bg-white p-2"
          />
        </div>

        {manualKey && (
          <div className="space-y-1.5">
            <Label className="text-[11px]">Can&apos;t scan? Enter this key manually:</Label>
            <div className="flex items-stretch gap-2">
              <code className="flex-1 truncate rounded-lg border border-border bg-muted/50 px-3 py-2 font-mono text-[11px]">
                {manualKey}
              </code>
              <Button type="button" variant="outline" size="sm" onClick={copySecret}>
                {secretCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              </Button>
            </div>
          </div>
        )}

        <div className="space-y-1 border-t border-border/60 pt-5">
          <h2 className="text-sm font-semibold">2. Verify the code</h2>
          <p className="text-xs text-muted-foreground">
            Type the current 6-digit code shown in your authenticator app to confirm.
          </p>
        </div>

        <form onSubmit={onConfirm} className="space-y-3">
          <Input
            ref={codeRef}
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            disabled={confirming}
            placeholder="123456"
            className="text-center text-lg tracking-[0.5em]"
          />
          {confirmError && (
            <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{confirmError}</span>
            </div>
          )}
          <Button
            type="submit"
            variant="gradient"
            size="lg"
            className="w-full"
            disabled={confirming || code.length !== 6}
          >
            {confirming ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" /> Verifying…
              </>
            ) : (
              <>
                <ShieldCheck className="h-4 w-4" /> Enable two-factor authentication
              </>
            )}
          </Button>
        </form>
      </div>
    </Shell>
  );
}

function parseOtpauthSecret(url: string): string | null {
  // otpauth://totp/{label}?secret=XYZ&issuer=...
  try {
    // Standard URL parser doesn't like the otpauth scheme, but the secret is
    // always after `secret=` so a regex is fine — and avoids us having to
    // import a parser just for this.
    const match = url.match(/[?&]secret=([^&]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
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
      <div className="w-full max-w-md space-y-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <Logo size={48} />
          <div className="space-y-1">
            <h1 className="text-xl font-semibold tracking-tight">Set up two-factor authentication</h1>
            <p className="text-xs text-muted-foreground">
              DEVOPS accounts require TOTP. This takes about a minute.
            </p>
          </div>
        </div>

        <Card>
          <CardContent className="p-5">
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Preparing your secret…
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
