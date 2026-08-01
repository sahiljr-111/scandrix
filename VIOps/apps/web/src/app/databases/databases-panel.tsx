'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Database, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import {
  createDatabase,
  deleteDatabase,
  testDatabaseConnection,
  triggerDatabaseInspection,
  updateDatabase,
  type DatabaseSummary,
  type DbEnvironment,
  type RdsResourceType,
} from '@/lib/api-client';
import { formatDate } from '@/lib/utils';

const ENVIRONMENTS: DbEnvironment[] = ['STAGING', 'PRODUCTION', 'OTHER'];
const RDS_RESOURCE_TYPES: RdsResourceType[] = ['DB_INSTANCE', 'AURORA_CLUSTER'];

type Mode = { kind: 'idle' } | { kind: 'create' } | { kind: 'edit'; db: DatabaseSummary };

export function DatabasesPanel({
  initial,
  className,
}: {
  initial: DatabaseSummary[];
  className?: string;
}) {
  const router = useRouter();
  const [items, setItems] = useState<DatabaseSummary[]>(initial);
  const [mode, setMode] = useState<Mode>(initial.length === 0 ? { kind: 'create' } : { kind: 'idle' });
  const [pendingAction, setPendingAction] = useState<
    | { kind: 'delete' | 'refresh'; db: DatabaseSummary }
    | null
  >(null);
  const [busy, setBusy] = useState(false);

  async function runConfirmedAction() {
    if (!pendingAction) return;
    const { kind, db } = pendingAction;
    setBusy(true);
    try {
      if (kind === 'delete') {
        await deleteDatabase(db.id);
        setItems((prev) => prev.filter((d) => d.id !== db.id));
        toast({ tone: 'success', title: `Deleted ${db.label}` });
        router.refresh();
      } else {
        await triggerDatabaseInspection(db.id);
        toast({
          tone: 'success',
          title: `Schema refresh started for ${db.label}`,
          description: 'A new snapshot will replace the cached one once inspection completes.',
        });
        router.refresh();
      }
      setPendingAction(null);
    } catch (err) {
      toast({
        tone: 'error',
        title: kind === 'delete' ? 'Delete failed' : 'Refresh failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={cn('space-y-4', className)}>
      {mode.kind === 'idle' && (
        <div className="flex justify-end">
          <Button size="sm" onClick={() => setMode({ kind: 'create' })}>
            <Plus className="h-3.5 w-3.5" /> Add connection
          </Button>
        </div>
      )}

      {mode.kind !== 'idle' && (
        <Card>
          <CardContent className="p-5">
            <DatabaseForm
              editing={mode.kind === 'edit' ? mode.db : null}
              onCancel={() => setMode({ kind: 'idle' })}
              onSaved={(db) => {
                if (mode.kind === 'edit') {
                  setItems((prev) => prev.map((d) => (d.id === db.id ? db : d)));
                  toast({ tone: 'success', title: `Updated ${db.label}` });
                } else {
                  setItems((prev) => [...prev, db]);
                  toast({ tone: 'success', title: `Added ${db.label}` });
                }
                setMode({ kind: 'idle' });
                router.refresh();
              }}
            />
          </CardContent>
        </Card>
      )}

      {items.length > 0 && (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Label</TableHead>
                  <TableHead>Environment</TableHead>
                  <TableHead>Host / DB</TableHead>
                  <TableHead>RDS health</TableHead>
                  <TableHead>User</TableHead>
                  <TableHead>Last inspected</TableHead>
                  <TableHead className="w-40 text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((db) => (
                  <TableRow key={db.id}>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Database className="h-4 w-4 text-muted-foreground" />
                        <span className="font-semibold">{db.label}</span>
                      </div>
                    </TableCell>
                    <TableCell>
                      <EnvBadge env={db.environment} />
                    </TableCell>
                    <TableCell>
                      <code className="text-xs">
                        {db.host}:{db.port}
                      </code>
                      <div className="text-xs text-muted-foreground">{db.databaseName}</div>
                    </TableCell>
                    <TableCell>
                      {db.rdsResourceType ? (
                        <div className="space-y-0.5 text-xs">
                          <Badge variant="outline">{db.rdsResourceType}</Badge>
                          <div className="max-w-[220px] truncate font-mono text-muted-foreground">
                            {db.rdsResourceType === 'AURORA_CLUSTER'
                              ? db.rdsDbClusterIdentifier
                              : db.rdsDbInstanceIdentifier}
                          </div>
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">Not configured</span>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{db.username}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {formatDate(db.lastInspectedAt)}
                    </TableCell>
                    <TableCell className="space-x-1 text-right">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setMode({ kind: 'edit', db })}
                        title="Edit credentials"
                      >
                        <Pencil className="h-3 w-3" />
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setPendingAction({ kind: 'refresh', db })}
                        title="Re-fetch fresh schema"
                      >
                        <RefreshCw className="h-3 w-3" />
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setPendingAction({ kind: 'delete', db })}
                        title="Delete connection"
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <ConfirmDialog
        open={pendingAction !== null}
        onOpenChange={(o) => !o && setPendingAction(null)}
        destructive={pendingAction?.kind === 'delete'}
        busy={busy}
        title={
          pendingAction?.kind === 'delete'
            ? `Delete ${pendingAction.db.label}?`
            : pendingAction?.kind === 'refresh'
              ? `Refresh schema for ${pendingAction.db.label}?`
              : ''
        }
        description={
          pendingAction?.kind === 'delete' ? (
            <span>
              This will <strong>permanently delete</strong> the connection and detach it from every
              repository that has it attached. Stored snapshots and the encrypted password are
              removed. This cannot be undone.
            </span>
          ) : pendingAction?.kind === 'refresh' ? (
            'Triggers a fresh INFORMATION_SCHEMA read. A new snapshot will replace the cached one once the inspector completes.'
          ) : (
            ''
          )
        }
        confirmLabel={pendingAction?.kind === 'delete' ? 'Delete connection' : 'Refresh schema'}
        onConfirm={runConfirmedAction}
      />
    </div>
  );
}

function EnvBadge({ env }: { env: DbEnvironment }) {
  const tone = env === 'PRODUCTION' ? 'destructive' : env === 'STAGING' ? 'warning' : 'secondary';
  return <Badge variant={tone}>{env}</Badge>;
}

function DatabaseForm({
  editing,
  onCancel,
  onSaved,
}: {
  editing: DatabaseSummary | null;
  onCancel: () => void;
  onSaved: (db: DatabaseSummary) => void;
}) {
  const [label, setLabel] = useState(editing?.label ?? '');
  const [environment, setEnvironment] = useState<DbEnvironment>(editing?.environment ?? 'STAGING');
  const [host, setHost] = useState(editing?.host ?? '');
  const [port, setPort] = useState(String(editing?.port ?? 3306));
  const [username, setUsername] = useState(editing?.username ?? '');
  const [databaseName, setDatabaseName] = useState(editing?.databaseName ?? '');
  const [password, setPassword] = useState('');
  const [notes, setNotes] = useState(editing?.notes ?? '');
  const [awsRegion, setAwsRegion] = useState(editing?.awsRegion ?? '');
  const [rdsResourceType, setRdsResourceType] = useState<RdsResourceType | ''>(
    editing?.rdsResourceType ?? '',
  );
  const [rdsDbInstanceIdentifier, setRdsDbInstanceIdentifier] = useState(
    editing?.rdsDbInstanceIdentifier ?? '',
  );
  const [rdsDbClusterIdentifier, setRdsDbClusterIdentifier] = useState(
    editing?.rdsDbClusterIdentifier ?? '',
  );
  const [rdsInstanceIdentifierForHealth, setRdsInstanceIdentifierForHealth] = useState(
    editing?.rdsInstanceIdentifierForHealth ?? '',
  );
  const [submitting, setSubmitting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isEdit = editing !== null;

  function values() {
    return {
      label: label.trim(),
      environment,
      host: host.trim(),
      port: Number(port),
      username: username.trim(),
      databaseName: databaseName.trim(),
      password,
      notes: notes.trim() || undefined,
      awsRegion: awsRegion.trim() || null,
      rdsResourceType: rdsResourceType || null,
      rdsDbInstanceIdentifier: rdsDbInstanceIdentifier.trim() || null,
      rdsDbClusterIdentifier: rdsDbClusterIdentifier.trim() || null,
      rdsInstanceIdentifierForHealth: rdsInstanceIdentifierForHealth.trim() || null,
    };
  }

  async function onTest(e: React.MouseEvent) {
    e.preventDefault();
    setTesting(true);
    setTestResult(null);
    setError(null);
    try {
      const v = values();
      if (!v.password) {
        setTestResult({ ok: false, message: 'Password is required to test the connection.' });
        return;
      }
      const res = await testDatabaseConnection({
        host: v.host,
        port: v.port,
        username: v.username,
        databaseName: v.databaseName,
        password: v.password,
      });
      setTestResult(
        res.ok ? { ok: true, message: res.serverVersion } : { ok: false, message: res.message },
      );
    } catch (err) {
      setTestResult({ ok: false, message: err instanceof Error ? err.message : 'Test failed.' });
    } finally {
      setTesting(false);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const v = values();
      let db: DatabaseSummary;
      if (isEdit && editing) {
        // Send only the password when the user actually typed one — otherwise
        // it stays unchanged. Other fields go through every time so users can
        // rename / change env / move hosts freely.
        db = await updateDatabase(editing.id, {
          label: v.label,
          environment: v.environment,
          host: v.host,
          port: v.port,
          username: v.username,
          databaseName: v.databaseName,
          notes: v.notes ?? '',
          awsRegion: v.awsRegion,
          rdsResourceType: v.rdsResourceType,
          rdsDbInstanceIdentifier: v.rdsDbInstanceIdentifier,
          rdsDbClusterIdentifier: v.rdsDbClusterIdentifier,
          rdsInstanceIdentifierForHealth: v.rdsInstanceIdentifierForHealth,
          ...(v.password ? { password: v.password } : {}),
        });
      } else {
        if (!v.password) {
          setError('Password is required when adding a new connection.');
          setSubmitting(false);
          return;
        }
        db = await createDatabase(v);
      }
      onSaved(db);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save database.');
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div>
        <div className="text-sm font-semibold">
          {isEdit ? `Edit ${editing!.label}` : 'New database connection'}
        </div>
        <div className="mt-0.5 text-xs text-muted-foreground">
          {isEdit
            ? 'Update any field. Leave password blank to keep the stored credential unchanged.'
            : 'Encrypted at rest. Use a read-only DB user when possible.'}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <Label htmlFor="db-label">Label *</Label>
          <Input
            id="db-label"
            placeholder="RC"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="db-env">Environment *</Label>
          <select
            id="db-env"
            value={environment}
            onChange={(e) => setEnvironment(e.target.value as DbEnvironment)}
            className="h-10 w-full rounded-lg border border-border bg-card px-3 text-sm transition-colors focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15"
            required
          >
            {ENVIRONMENTS.map((env) => (
              <option key={env} value={env}>
                {env}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5 col-span-2">
          <Label htmlFor="db-host">Host *</Label>
          <Input
            id="db-host"
            placeholder="rto-staging.xxxx.ap-south-1.rds.amazonaws.com"
            value={host}
            onChange={(e) => setHost(e.target.value)}
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="db-port">Port *</Label>
          <Input
            id="db-port"
            type="number"
            value={port}
            onChange={(e) => setPort(e.target.value)}
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="db-name">Database name *</Label>
          <Input
            id="db-name"
            placeholder="RTO_VICKY_TEST"
            value={databaseName}
            onChange={(e) => setDatabaseName(e.target.value)}
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="db-user">Username *</Label>
          <Input
            id="db-user"
            placeholder="scandrix_readonly"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="db-pass">
            Password {isEdit ? '' : '*'}
            {isEdit && (
              <span className="ml-1 text-[10px] font-normal text-muted-foreground">
                (leave blank to keep current)
              </span>
            )}
          </Label>
          <Input
            id="db-pass"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            placeholder={isEdit ? '••••••••' : ''}
            required={!isEdit}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="db-aws-region">AWS region</Label>
          <Input
            id="db-aws-region"
            placeholder="ap-south-1"
            value={awsRegion}
            onChange={(e) => setAwsRegion(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="db-rds-resource-type">RDS resource type</Label>
          <select
            id="db-rds-resource-type"
            value={rdsResourceType}
            onChange={(e) => setRdsResourceType(e.target.value as RdsResourceType | '')}
            className="h-10 w-full rounded-lg border border-border bg-card px-3 text-sm transition-colors focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15"
          >
            <option value="">Not configured</option>
            {RDS_RESOURCE_TYPES.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="db-rds-instance-id">DB instance identifier</Label>
          <Input
            id="db-rds-instance-id"
            placeholder="orders-prod-1"
            value={rdsDbInstanceIdentifier}
            onChange={(e) => setRdsDbInstanceIdentifier(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="db-rds-cluster-id">Aurora cluster identifier</Label>
          <Input
            id="db-rds-cluster-id"
            placeholder="orders-prod-cluster"
            value={rdsDbClusterIdentifier}
            onChange={(e) => setRdsDbClusterIdentifier(e.target.value)}
          />
        </div>
        <div className="space-y-1.5 col-span-2">
          <Label htmlFor="db-rds-instance-health-id">Aurora instance identifier for health</Label>
          <Input
            id="db-rds-instance-health-id"
            placeholder="Optional writer or reader instance identifier"
            value={rdsInstanceIdentifierForHealth}
            onChange={(e) => setRdsInstanceIdentifierForHealth(e.target.value)}
          />
        </div>
        <div className="space-y-1.5 col-span-2">
          <Label htmlFor="db-notes">Notes</Label>
          <Input
            id="db-notes"
            placeholder="Optional context for your team"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>
      </div>

      {testResult && (
        <div
          className={cn(
            'rounded-md border px-3 py-2 text-sm',
            testResult.ok
              ? 'border-success/50 bg-success/10 text-success'
              : 'border-destructive/50 bg-destructive/10 text-destructive',
          )}
        >
          {testResult.ok
            ? `Connection OK${testResult.message ? ` — MySQL ${testResult.message}` : ''}`
            : `Connection failed: ${testResult.message}`}
        </div>
      )}

      {error && (
        <div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      )}

      <div className="flex gap-2">
        <Button type="submit" variant="gradient" disabled={submitting}>
          {submitting ? 'Saving…' : isEdit ? 'Save changes' : 'Add connection'}
        </Button>
        <Button type="button" variant="outline" onClick={onTest} disabled={testing}>
          {testing ? 'Testing…' : 'Test connection'}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
