'use client';

import { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';

/**
 * Light / dark theme toggle. Persists choice in localStorage; falls back to
 * the system preference on first visit.
 *
 * Tailwind is configured with `darkMode: ['class']`, so we toggle by
 * adding / removing the `dark` class on <html>. Doing it client-side
 * means a brief flash on first load — see the inline script in
 * apps/web/src/app/layout.tsx that sets the class BEFORE React hydrates
 * to avoid the flash. (Both files together complete the no-flash setup.)
 */

const STORAGE_KEY = 'scandrix:theme';
type Theme = 'light' | 'dark';

function readPreferredTheme(): Theme {
  if (typeof window === 'undefined') return 'light';
  const saved = window.localStorage.getItem(STORAGE_KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.style.colorScheme = theme; // hints native form controls
}

export function ThemeToggle() {
  // `mounted` guards against the server/client mismatch: on the server we
  // don't know the user's theme, so we render a neutral button label until
  // the first effect runs.
  const [mounted, setMounted] = useState(false);
  const [theme, setTheme] = useState<Theme>('light');

  useEffect(() => {
    const initial = readPreferredTheme();
    setTheme(initial);
    applyTheme(initial);
    setMounted(true);
  }, []);

  function toggle(): void {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    applyTheme(next);
    window.localStorage.setItem(STORAGE_KEY, next);
  }

  const Icon = theme === 'dark' ? Sun : Moon;
  // aria-label flips so screen readers announce the resulting state
  // (action-oriented label), matching what the user clicks for.
  const label = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={label}
      title={label}
      className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      {mounted ? <Icon className="h-4 w-4" /> : <Moon className="h-4 w-4 opacity-0" />}
    </button>
  );
}
