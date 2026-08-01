'use client';

import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  LogOut,
  Shield,
  User as UserIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { logout, type CurrentUserInfo } from '@/lib/api-client';

/**
 * Sidebar account card. Sits in the sidebar footer, opens an upward popover
 * with full user details + sign-out. Designed to fill the sidebar's 256-px
 * width without overflowing, and styled to match the sidebar's tokens
 * (border-sidebar-border, sidebar-accent on hover) so it doesn't read as a
 * grafted-on widget.
 */
export function SidebarUserCard({ user }: { user: CurrentUserInfo }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const initial = (user.displayName?.[0] ?? user.email[0] ?? '?').toUpperCase();
  const isDevops = user.role === 'DEVOPS';

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  async function onLogout() {
    setBusy(true);
    try {
      await logout();
    } catch {
      // best-effort — proceed to /login regardless. Server-side cookie may
      // linger until JWT expiry, but the user can no longer use the UI.
    }
    window.location.assign('/login');
  }

  return (
    <div ref={rootRef} className="relative">
      {open && (
        <div
          role="menu"
          aria-label="Account menu"
          className="absolute bottom-[calc(100%+8px)] left-0 right-0 z-50 overflow-hidden rounded-xl border border-sidebar-border bg-popover shadow-elevated animate-fade-in"
        >
          <div className="space-y-2.5 border-b border-sidebar-border px-4 py-3.5">
            <div className="flex items-start gap-2.5">
              <span
                className={cn(
                  'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-sm font-semibold text-white shadow-sm',
                  isDevops ? 'gradient-primary' : 'bg-muted-foreground',
                )}
                aria-hidden="true"
              >
                {initial}
              </span>
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="truncate text-sm font-semibold leading-tight text-foreground">
                  {user.displayName ?? user.email}
                </div>
                {user.displayName && (
                  <div className="truncate text-[11px] text-muted-foreground">{user.email}</div>
                )}
              </div>
            </div>
            <div>
              {isDevops ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-primary">
                  <Shield className="h-2.5 w-2.5" />
                  DEVOPS
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  <UserIcon className="h-2.5 w-2.5" />
                  Standard user
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onLogout}
            role="menuitem"
            className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
          >
            <LogOut className="h-3.5 w-3.5" />
            {busy ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={cn(
          'flex w-full items-center gap-2.5 rounded-xl border bg-card px-2.5 py-2 transition-all',
          open
            ? 'border-primary/40 shadow-soft'
            : 'border-sidebar-border hover:border-sidebar-border/60 hover:bg-sidebar-accent/60',
        )}
      >
        <span
          className={cn(
            'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-sm font-semibold text-white shadow-sm',
            isDevops ? 'gradient-primary' : 'bg-muted-foreground',
          )}
          aria-hidden="true"
        >
          {initial}
        </span>
        <div className="min-w-0 flex-1 text-left">
          <div className="truncate text-sm font-medium leading-tight text-foreground">
            {user.displayName ?? user.email.split('@')[0]}
          </div>
          <div className="truncate text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            {isDevops ? 'DEVOPS' : 'Standard user'}
          </div>
        </div>
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronUp className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        )}
      </button>
    </div>
  );
}
