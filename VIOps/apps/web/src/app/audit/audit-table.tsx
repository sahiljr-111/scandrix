'use client';

import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { AuditLogEntry } from '@/lib/api-client';

/**
 * Compact audit-log viewer. Client-side filter only — the API already trims
 * to the latest 200 entries, which is more than enough for an internal tool.
 * If volume ever grows past a few thousand events/day we'd swap to
 * server-side pagination, but for now this is fast and simple.
 */
export function AuditTable({ initialEntries }: { initialEntries: AuditLogEntry[] }) {
  const [q, setQ] = useState('');
  const [actionFilter, setActionFilter] = useState<string | 'ALL'>('ALL');

  const actions = useMemo(() => {
    const set = new Set<string>();
    initialEntries.forEach((e) => set.add(e.action));
    return Array.from(set).sort();
  }, [initialEntries]);

  const filtered = useMemo(() => {
    return initialEntries.filter((e) => {
      if (actionFilter !== 'ALL' && e.action !== actionFilter) return false;
      if (!q) return true;
      const needle = q.toLowerCase();
      return (
        e.action.toLowerCase().includes(needle) ||
        (e.actorEmail ?? '').toLowerCase().includes(needle) ||
        (e.subjectId ?? '').toLowerCase().includes(needle) ||
        (e.ip ?? '').toLowerCase().includes(needle)
      );
    });
  }, [initialEntries, q, actionFilter]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[240px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search actor, action, subject…"
            className="pl-9"
          />
        </div>
        <select
          value={actionFilter}
          onChange={(e) => setActionFilter(e.target.value as typeof actionFilter)}
          className="h-9 rounded-lg border border-border bg-card px-2 text-sm transition-colors focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15"
        >
          <option value="ALL">All actions</option>
          {actions.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
      </div>

      {filtered.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            No audit entries match.
          </CardContent>
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="divide-y divide-border">
            {filtered.map((e) => (
              <Row key={e.id} entry={e} />
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}

function Row({ entry }: { entry: AuditLogEntry }) {
  const ts = new Date(entry.createdAt);
  const tone = actionTone(entry.action);

  return (
    <div className="grid grid-cols-1 gap-2 px-4 py-3 sm:grid-cols-[160px,1fr,200px]">
      <div className="text-[11px] text-muted-foreground">
        {ts.toLocaleString()}
      </div>
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <Badge className={cn('font-mono text-[10px] uppercase', tone)}>
            {entry.action}
          </Badge>
          {entry.subjectType && (
            <span className="text-[11px] text-muted-foreground">
              on {entry.subjectType.toLowerCase()}
              {entry.subjectId ? ` ${entry.subjectId.slice(0, 8)}…` : ''}
            </span>
          )}
        </div>
        {entry.payload !== null && entry.payload !== undefined && (
          <pre className="overflow-x-auto rounded bg-muted/50 px-2 py-1 text-[10px] leading-tight text-muted-foreground">
            {JSON.stringify(entry.payload)}
          </pre>
        )}
      </div>
      <div className="text-[11px] text-muted-foreground">
        <div className="truncate">
          {entry.actor?.email ?? entry.actorEmail ?? <span className="italic">system</span>}
        </div>
        {entry.ip && <div className="font-mono">{entry.ip}</div>}
      </div>
    </div>
  );
}

function actionTone(action: string): string {
  if (action.startsWith('LOGIN_FAILURE') || action.endsWith('_REJECTED'))
    return 'bg-destructive/15 text-destructive';
  if (action.startsWith('TOTP_') || action.startsWith('ROLE_'))
    return 'bg-blue-500/15 text-blue-600 dark:text-blue-400';
  if (action.endsWith('_CREATED') || action.endsWith('_ENABLED') || action.endsWith('_APPROVED'))
    return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400';
  if (action.endsWith('_DELETED') || action.endsWith('_DEACTIVATED'))
    return 'bg-orange-500/15 text-orange-700 dark:text-orange-500';
  return 'bg-muted text-muted-foreground';
}
