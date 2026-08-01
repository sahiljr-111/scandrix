'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Database, Link as LinkIcon, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { toast } from '@/components/ui/toast';
import {
  attachDatabaseToRepository,
  detachDatabaseFromRepository,
  listDatabases,
  listRepositoryDatabases,
  triggerDatabaseInspection,
  type DatabaseSummary,
} from '@/lib/api-client';
import { formatDate } from '@/lib/utils';

/**
 * Repository ↔ database attachments. Databases live in the global registry
 * now — this card just attaches/detaches existing ones. Use the global
 * Databases section to add new connections.
 */
export function TargetDatabasesCard({ repositoryId }: { repositoryId: string }) {
  const router = useRouter();
  const [attached, setAttached] = useState<DatabaseSummary[]>([]);
  const [registry, setRegistry] = useState<DatabaseSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [picking, setPicking] = useState(false);
  const [pendingAction, setPendingAction] = useState<
    | { kind: 'detach' | 'refresh'; db: DatabaseSummary }
    | null
  >(null);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    try {
      const [a, r] = await Promise.all([
        listRepositoryDatabases(repositoryId),
        listDatabases(),
      ]);
      setAttached(a.items);
      setRegistry(r.items);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repositoryId]);

  async function onAttach(databaseId: string, label: string) {
    try {
      await attachDatabaseToRepository(repositoryId, databaseId);
      setPicking(false);
      toast({ tone: 'success', title: `Attached ${label}` });
      refresh();
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Attach failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
    }
  }

  async function runConfirmedAction() {
    if (!pendingAction) return;
    const { kind, db } = pendingAction;
    setBusy(true);
    try {
      if (kind === 'detach') {
        await detachDatabaseFromRepository(repositoryId, db.id);
        toast({ tone: 'success', title: `Detached ${db.label}` });
        refresh();
      } else {
        await triggerDatabaseInspection(db.id);
        toast({
          tone: 'success',
          title: `Schema refresh started for ${db.label}`,
          description: 'The new snapshot will appear once inspection completes.',
        });
        router.refresh();
      }
      setPendingAction(null);
    } catch (err) {
      toast({
        tone: 'error',
        title: kind === 'detach' ? 'Detach failed' : 'Refresh failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
    } finally {
      setBusy(false);
    }
  }

  const attachedIds = new Set(attached.map((d) => d.id));
  const available = registry.filter((d) => !attachedIds.has(d.id));

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <Database className="h-4 w-4" /> Attached databases
            </CardTitle>
            <CardDescription>
              The DBs this repo&apos;s scans inspect (filtered per scan by environment). Add new
              connections in the global <Link href="/databases" className="text-primary hover:underline">Databases</Link> section, then attach them here.
            </CardDescription>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" asChild>
              <Link href="/databases">
                <Plus className="h-3.5 w-3.5" /> New DB
              </Link>
            </Button>
            <Button size="sm" onClick={() => setPicking((v) => !v)} disabled={available.length === 0}>
              <LinkIcon className="h-3.5 w-3.5" />
              {picking ? 'Cancel' : 'Attach'}
            </Button>
          </div>
        </div>
      </CardHeader>

      {picking && (
        <CardContent>
          <div className="rounded-lg border border-border bg-card">
            <div className="border-b border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
              Pick a database from the registry to attach
            </div>
            {available.length === 0 ? (
              <div className="px-4 py-6 text-sm text-muted-foreground">
                No unattached databases in the registry. Add one in the Databases section first.
              </div>
            ) : (
              <ul className="divide-y divide-border/60">
                {available.map((db) => (
                  <li key={db.id}>
                    <button
                      type="button"
                      onClick={() => onAttach(db.id, db.label)}
                      className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-accent"
                    >
                      <div className="flex items-center gap-3">
                        <Database className="h-4 w-4 text-muted-foreground" />
                        <div>
                          <div className="text-sm font-semibold">{db.label}</div>
                          <code className="text-[11px] text-muted-foreground">
                            {db.databaseName} · {db.host}
                          </code>
                        </div>
                      </div>
                      <EnvBadge env={db.environment} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </CardContent>
      )}

      <CardContent className="p-0">
        {loading ? (
          <div className="px-6 pb-6 text-sm text-muted-foreground">Loading…</div>
        ) : attached.length === 0 ? (
          <div className="px-6 pb-6 text-sm text-muted-foreground">
            No databases attached yet. Click <strong>Attach</strong> to pick one from the registry.
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Label</TableHead>
                <TableHead>Environment</TableHead>
                <TableHead>Host / DB</TableHead>
                <TableHead>Last inspected</TableHead>
                <TableHead className="w-32 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {attached.map((td) => (
                <TableRow key={td.id}>
                  <TableCell>
                    <Badge variant="outline">{td.label}</Badge>
                  </TableCell>
                  <TableCell>
                    <EnvBadge env={td.environment} />
                  </TableCell>
                  <TableCell>
                    <code className="text-xs">
                      {td.host}:{td.port}
                    </code>
                    <div className="text-xs text-muted-foreground">{td.databaseName}</div>
                  </TableCell>
                  <TableCell className="text-sm">{formatDate(td.lastInspectedAt)}</TableCell>
                  <TableCell className="space-x-1 text-right">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setPendingAction({ kind: 'refresh', db: td })}
                      title="Re-fetch fresh schema"
                    >
                      <RefreshCw className="h-3 w-3" />
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setPendingAction({ kind: 'detach', db: td })}
                      title="Detach from this repository"
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>

      <ConfirmDialog
        open={pendingAction !== null}
        onOpenChange={(o) => !o && setPendingAction(null)}
        destructive={pendingAction?.kind === 'detach'}
        busy={busy}
        title={
          pendingAction?.kind === 'detach'
            ? `Detach ${pendingAction.db.label}?`
            : pendingAction?.kind === 'refresh'
              ? `Refresh ${pendingAction.db.label}?`
              : ''
        }
        description={
          pendingAction?.kind === 'detach'
            ? 'The repository will no longer scan this database. The connection itself stays in the global Databases section and can be reattached anytime.'
            : pendingAction?.kind === 'refresh'
              ? 'Triggers a fresh INFORMATION_SCHEMA read. A new snapshot will replace the cached one once the inspector completes.'
              : ''
        }
        confirmLabel={pendingAction?.kind === 'detach' ? 'Detach' : 'Refresh schema'}
        onConfirm={runConfirmedAction}
      />
    </Card>
  );
}

function EnvBadge({ env }: { env: DatabaseSummary['environment'] }) {
  const tone =
    env === 'PRODUCTION'
      ? 'destructive'
      : env === 'STAGING'
        ? 'warning'
        : 'secondary';
  return <Badge variant={tone}>{env}</Badge>;
}
