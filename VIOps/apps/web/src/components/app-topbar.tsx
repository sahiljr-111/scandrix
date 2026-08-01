'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Plus } from 'lucide-react';
import { GlobalSearch } from './global-search';
import { ThemeToggle } from './theme-toggle';
import type { CurrentUserInfo } from '@/lib/api-client';

function titleFor(pathname: string): string {
  if (pathname === '/') return 'Dashboard';
  if (pathname.startsWith('/repositories/new')) return 'Onboard repository';
  if (pathname.startsWith('/repositories')) return 'Repositories';
  if (pathname.startsWith('/scans')) return 'Scans';
  if (pathname.startsWith('/query-analyzer/executions')) return 'Executions';
  if (pathname.startsWith('/query-analyzer')) return 'Query Analyzer';
  return 'Scandrix';
}

export function AppTopbar({ user }: { user: CurrentUserInfo }) {
  const pathname = usePathname() ?? '/';
  const title = titleFor(pathname);
  const isDevops = user.role === 'DEVOPS';

  return (
    <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-border/70 bg-background/85 px-6 backdrop-blur-md">
      <div className="flex items-center gap-3">
        <h2 className="text-sm font-semibold text-muted-foreground">{title}</h2>
      </div>
      <div className="flex items-center gap-2">
        <GlobalSearch />
        <ThemeToggle />
        {/* Onboard-repo is DEVOPS-only per the role matrix. Hidden for normal
            users; the server-side endpoint also gates this (Phase 2 work),
            so the UI here is consistent with what would be allowed anyway. */}
        {isDevops && (
          <Link
            href="/repositories/new"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg gradient-primary px-3 text-sm font-medium text-white shadow-sm transition-all hover:shadow-elevated hover:brightness-110 active:scale-[0.98]"
          >
            <Plus className="h-4 w-4" />
            <span className="hidden sm:inline">Onboard repository</span>
          </Link>
        )}
      </div>
    </header>
  );
}
