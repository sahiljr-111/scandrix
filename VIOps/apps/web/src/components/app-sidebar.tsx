'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  CheckSquare,
  Database,
  GitBranch,
  LayoutDashboard,
  ListChecks,
  ShieldAlert,
  Sparkles,
  Activity,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';
import { Logo } from '@/components/logo';
import { SidebarUserCard } from '@/components/sidebar-user-card';
import type { CurrentUserInfo } from '@/lib/api-client';
import { cn } from '@/lib/utils';

interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  match?: (pathname: string) => boolean;
}

/**
 * Builds the nav arrays per role. We compute these per-render rather than
 * keeping a global constant so role changes (e.g. an admin demoting a user
 * mid-session) reshape the sidebar on the next render.
 *
 * Role matrix:
 *   - Databases page → DEVOPS only (CRUD pivots through credentials)
 *   - Approvals page → DEVOPS only (review queue)
 *   - Everything else → both roles (with server-side repo-scope filtering)
 */
function buildNav(role: CurrentUserInfo['role']): {
  primary: NavItem[];
  tools: NavItem[];
  admin: NavItem[];
} {
  const isDevops = role === 'DEVOPS';
  const primary: NavItem[] = [
    { label: 'Dashboard', href: '/', icon: LayoutDashboard, match: (p) => p === '/' },
    {
      label: 'Repositories',
      href: '/repositories',
      icon: GitBranch,
      match: (p) => p.startsWith('/repositories'),
    },
    ...(isDevops
      ? [
          {
            label: 'Databases',
            href: '/databases',
            icon: Database,
            match: (p: string) => p.startsWith('/databases'),
          },
        ]
      : []),
    {
      label: 'Scans',
      href: '/scans',
      icon: Activity,
      match: (p) => p.startsWith('/scans'),
    },
  ];
  const tools: NavItem[] = [
    {
      label: 'Query Analyzer',
      href: '/query-analyzer',
      icon: Sparkles,
      match: (p) =>
        p === '/query-analyzer' ||
        (p.startsWith('/query-analyzer/') && !p.startsWith('/query-analyzer/executions')),
    },
    {
      label: 'Executions',
      href: '/query-analyzer/executions',
      icon: ListChecks,
      match: (p) => p.startsWith('/query-analyzer/executions'),
    },
    ...(isDevops
      ? [
          {
            label: 'Approvals',
            href: '/approvals',
            icon: CheckSquare,
            match: (p: string) => p.startsWith('/approvals'),
          },
        ]
      : []),
  ];
  // DEVOPS-only admin section. Stays empty for NORMAL users so they don't even
  // see the group header for surfaces they can't open.
  const admin: NavItem[] = isDevops
    ? [
        {
          label: 'Users',
          href: '/users',
          icon: UsersRound,
          match: (p: string) => p.startsWith('/users'),
        },
        {
          label: 'Audit log',
          href: '/audit',
          icon: ShieldAlert,
          match: (p: string) => p.startsWith('/audit'),
        },
      ]
    : [];
  return { primary, tools, admin };
}

export function AppSidebar({ user }: { user: CurrentUserInfo }) {
  const pathname = usePathname() ?? '/';
  const { primary, tools, admin } = buildNav(user.role);

  return (
    <aside className="sticky top-0 z-40 flex h-screen w-64 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground">
      {/* Brand — matches topbar height (h-16) for perfect horizontal alignment.
          Logo SVG carries its own gradient so it sits without a container. */}
      <Link href="/" className="flex h-16 shrink-0 items-center gap-2.5 border-b border-sidebar-border px-5 transition-opacity hover:opacity-90">
        <Logo size={32} />
        <div className="flex flex-col">
          <span className="text-sm font-semibold leading-tight">Scandrix</span>
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
            DB Governance
          </span>
        </div>
      </Link>

      {/* Nav */}
      <nav className="flex-1 overflow-y-auto px-3 py-5">
        <NavGroup label="Overview" items={primary} pathname={pathname} />
        <NavGroup label="Tools" items={tools} pathname={pathname} className="mt-6" />
        {admin.length > 0 && (
          <NavGroup label="Admin" items={admin} pathname={pathname} className="mt-6" />
        )}
      </nav>

      {/* Footer — account card with upward-opening dropdown. Replaces the
          earlier "Onboard repo" CTA (still available in the topbar for
          DEVOPS) so the sidebar bottom is now purely an account chip. */}
      <div className="border-t border-sidebar-border p-3">
        <SidebarUserCard user={user} />
      </div>
    </aside>
  );
}

function NavGroup({
  label,
  items,
  pathname,
  className,
}: {
  label: string;
  items: NavItem[];
  pathname: string;
  className?: string;
}) {
  return (
    <div className={className}>
      <div className="px-2 pb-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <ul className="space-y-0.5">
        {items.map((item) => {
          const active = item.match ? item.match(pathname) : pathname === item.href;
          const Icon = item.icon;
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                className={cn(
                  'group flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors',
                  active
                    ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                    : 'text-sidebar-foreground/70 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground',
                )}
              >
                <Icon
                  className={cn(
                    'h-4 w-4 transition-transform',
                    active ? 'text-sidebar-accent-foreground' : 'text-muted-foreground',
                    'group-hover:scale-110',
                  )}
                />
                <span>{item.label}</span>
                {active && (
                  <span className="ml-auto inline-block h-1.5 w-1.5 rounded-full bg-primary" />
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
