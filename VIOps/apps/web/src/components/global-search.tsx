'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Activity, GitBranch, Loader2, Search, Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  listQueryExecutions,
  listRepositories,
  listScans,
} from '@/lib/api-client';
import { shortSha } from '@/lib/utils';

type ResultGroup = 'Repositories' | 'Scans' | 'Executions';

interface Hit {
  group: ResultGroup;
  id: string;
  href: string;
  primary: string;
  secondary?: string;
  icon: React.ComponentType<{ className?: string }>;
}

export function GlobalSearch() {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [hits, setHits] = useState<Hit[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Close on outside click
  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  // Keyboard shortcut: Cmd/Ctrl+K to focus
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
      if (e.key === 'Escape') setOpen(false);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Debounced fetch on query change
  useEffect(() => {
    if (!open) return;
    const term = q.trim().toLowerCase();
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const [repos, scans, execs] = await Promise.all([
          listRepositories().catch(() => ({ items: [] })),
          listScans().catch(() => ({ items: [] })),
          listQueryExecutions().catch(() => ({ items: [] })),
        ]);

        const repoHits: Hit[] = repos.items
          .filter((r) =>
            term
              ? `${r.fullName} ${r.description ?? ''} ${r.defaultBranch}`
                  .toLowerCase()
                  .includes(term)
              : true,
          )
          .slice(0, 5)
          .map((r) => ({
            group: 'Repositories',
            id: r.id,
            href: `/repositories/${r.id}`,
            primary: r.fullName,
            secondary: r.description ?? r.defaultBranch,
            icon: GitBranch,
          }));

        const scanHits: Hit[] = scans.items
          .filter((s) =>
            term
              ? `${s.branch} ${s.commitSha ?? ''} ${s.status} ${s.trigger}`
                  .toLowerCase()
                  .includes(term)
              : true,
          )
          .slice(0, 5)
          .map((s) => ({
            group: 'Scans',
            id: s.id,
            href: `/scans/${s.id}`,
            primary: `${s.branch} · ${shortSha(s.commitSha)}`,
            secondary: `${s.status} · ${s.trigger}`,
            icon: Activity,
          }));

        const execHits: Hit[] = execs.items
          .filter((e) =>
            term
              ? `${e.sqlExecuted} ${e.assessment?.targetDb?.label ?? ''} ${e.status}`
                  .toLowerCase()
                  .includes(term)
              : true,
          )
          .slice(0, 5)
          .map((e) => ({
            group: 'Executions',
            id: e.id,
            href: `/query-analyzer/executions/${e.id}`,
            primary: e.sqlExecuted.slice(0, 80) + (e.sqlExecuted.length > 80 ? '…' : ''),
            secondary: `${e.assessment?.targetDb?.label ?? '—'} · ${e.status}`,
            icon: Sparkles,
          }));

        setHits([...repoHits, ...scanHits, ...execHits]);
      } finally {
        setLoading(false);
      }
    }, 200);
    return () => clearTimeout(t);
  }, [q, open]);

  const groups = useMemo(() => {
    const m = new Map<ResultGroup, Hit[]>();
    for (const h of hits) {
      const list = m.get(h.group) ?? [];
      list.push(h);
      m.set(h.group, list);
    }
    return m;
  }, [hits]);

  return (
    <div ref={containerRef} className="relative hidden md:block">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <input
        ref={inputRef}
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onFocus={() => setOpen(true)}
        placeholder="Search repos, scans, executions…"
        className="h-9 w-72 rounded-lg border border-border bg-card pl-9 pr-12 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring/40"
      />
      <kbd className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-mono text-muted-foreground">
        ⌘K
      </kbd>

      {open && (
        <div className="absolute right-0 top-[calc(100%+8px)] z-50 max-h-[420px] w-[420px] overflow-auto rounded-xl border border-border bg-popover p-2 shadow-elevated animate-fade-in">
          {loading && (
            <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Searching…
            </div>
          )}
          {!loading && hits.length === 0 && (
            <div className="px-3 py-8 text-center text-xs text-muted-foreground">
              {q.trim() ? 'No matches found.' : 'Type to search across repos, scans, and executions.'}
            </div>
          )}
          {!loading &&
            Array.from(groups.entries()).map(([group, items]) => (
              <div key={group} className="mb-1">
                <div className="px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {group}
                </div>
                <ul>
                  {items.map((hit) => {
                    const Icon = hit.icon;
                    return (
                      <li key={`${hit.group}-${hit.id}`}>
                        <Link
                          href={hit.href}
                          onClick={() => setOpen(false)}
                          className={cn(
                            'flex items-center gap-2.5 rounded-lg px-2 py-2 transition-colors hover:bg-accent',
                          )}
                        >
                          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                            <Icon className="h-3.5 w-3.5" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-medium">{hit.primary}</div>
                            {hit.secondary && (
                              <div className="truncate text-[11px] text-muted-foreground">
                                {hit.secondary}
                              </div>
                            )}
                          </div>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
