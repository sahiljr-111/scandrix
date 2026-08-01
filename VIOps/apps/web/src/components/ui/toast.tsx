'use client';

import { useEffect, useState } from 'react';
import { CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

export type ToastTone = 'success' | 'error' | 'info';

interface Toast {
  id: number;
  tone: ToastTone;
  title: string;
  description?: string;
}

type Listener = (t: Toast) => void;

const listeners = new Set<Listener>();
let nextId = 1;

/**
 * Fire a toast from anywhere — no React context needed. The module-level
 * subscription pattern keeps the API a plain function call so service code
 * can use it without prop-drilling, and there's no provider boilerplate.
 */
export function toast(input: { tone: ToastTone; title: string; description?: string }): void {
  const next: Toast = { id: nextId++, ...input };
  for (const fn of listeners) fn(next);
}

export function Toaster() {
  const [toasts, setToasts] = useState<Toast[]>([]);

  useEffect(() => {
    const fn: Listener = (t) => {
      setToasts((prev) => [...prev, t]);
      // Errors stick longer than successes — users need time to read.
      const ttl = t.tone === 'error' ? 7000 : 4000;
      setTimeout(() => setToasts((prev) => prev.filter((x) => x.id !== t.id)), ttl);
    };
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);

  if (toasts.length === 0) return null;

  return (
    <div
      role="region"
      aria-label="Status messages"
      // Below the topbar (h-16 ≈ 64px) + spacing. Matches topbar's right padding.
      className="pointer-events-none fixed right-6 top-20 z-50 flex w-full max-w-[22rem] flex-col gap-2"
    >
      {toasts.map((t) => (
        <ToastItem
          key={t.id}
          toast={t}
          onDismiss={() => setToasts((p) => p.filter((x) => x.id !== t.id))}
        />
      ))}
    </div>
  );
}

function ToastItem({ toast: t, onDismiss }: { toast: Toast; onDismiss: () => void }) {
  const Icon = t.tone === 'error' ? XCircle : t.tone === 'success' ? CheckCircle2 : Info;

  // Coloured left rail signals tone without tinting the whole surface. The
  // card stays solid white (opaque bg-card) so it reads clearly against the
  // blurred topbar / dotted background underneath.
  const accent =
    t.tone === 'success'
      ? 'before:bg-success'
      : t.tone === 'error'
        ? 'before:bg-destructive'
        : 'before:bg-primary';

  const iconBg =
    t.tone === 'success'
      ? 'bg-success/15 text-success'
      : t.tone === 'error'
        ? 'bg-destructive/15 text-destructive'
        : 'bg-primary/15 text-primary';

  return (
    <div
      role="alert"
      className={cn(
        'pointer-events-auto relative flex items-start gap-3 overflow-hidden rounded-xl border border-border bg-card p-3.5 pl-4 shadow-elevated animate-fade-in',
        'before:absolute before:inset-y-0 before:left-0 before:w-1',
        accent,
      )}
    >
      <div
        className={cn(
          'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg',
          iconBg,
        )}
      >
        <Icon className="h-4 w-4" />
      </div>
      <div className="min-w-0 flex-1 space-y-0.5 pr-2">
        <div className="text-sm font-semibold text-foreground">{t.title}</div>
        {t.description && (
          <div className="break-words text-xs leading-relaxed text-muted-foreground">
            {t.description}
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss"
        className="icon-button h-6 w-6 shrink-0"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
}
