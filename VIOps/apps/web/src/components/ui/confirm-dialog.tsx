'use client';

import { useEffect, useRef } from 'react';
import { AlertTriangle, Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** When true, the confirm button uses the destructive variant. */
  destructive?: boolean;
  /** Disables the confirm button + shows a spinner — for the duration of the async action. */
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
}

/**
 * A small modal styled to match the rest of the app — replaces `window.confirm`
 * so destructive actions get a proper, themed two-step interaction.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  busy = false,
  onConfirm,
}: ConfirmDialogProps) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  // Tracks whether we've already auto-focused for the current open session.
  // We focus the confirm button ONCE on the closed → open transition, then
  // never again until the user closes and re-opens. Without this, a parent
  // re-render (e.g. setReason on every keystroke in a textarea inside the
  // description slot) would re-run the focus effect and steal focus from
  // whatever the user was typing into.
  const focusedOnceRef = useRef(false);

  useEffect(() => {
    if (!open) {
      focusedOnceRef.current = false;
      return;
    }
    if (!focusedOnceRef.current) {
      focusedOnceRef.current = true;
      // Small timeout so the modal mounts before we try to focus.
      const t = setTimeout(() => confirmRef.current?.focus(), 30);
      return () => clearTimeout(t);
    }
  }, [open]);

  // Esc-to-close is independent of focus — keep it on its own effect so
  // parent-prop identity churn doesn't affect either behaviour.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !busy) onOpenChange(false);
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, busy, onOpenChange]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade-in"
    >
      {/* Backdrop */}
      <button
        type="button"
        aria-label="Close dialog"
        tabIndex={-1}
        onClick={() => !busy && onOpenChange(false)}
        className="absolute inset-0 bg-foreground/30 backdrop-blur-sm"
      />

      <div className="relative w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-elevated">
        <button
          type="button"
          aria-label="Close"
          disabled={busy}
          onClick={() => onOpenChange(false)}
          className="icon-button absolute right-2 top-2"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="flex items-start gap-3">
          <div
            className={cn(
              'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl',
              destructive ? 'bg-destructive/10 text-destructive' : 'bg-primary/10 text-primary',
            )}
          >
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1 pt-1">
            <h2 id="confirm-title" className="text-base font-semibold text-foreground">
              {title}
            </h2>
            {description && (
              <div className="mt-1 text-sm text-muted-foreground">{description}</div>
            )}
          </div>
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button
            ref={confirmRef}
            variant={destructive ? 'destructive' : 'default'}
            onClick={() => void onConfirm()}
            disabled={busy}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
