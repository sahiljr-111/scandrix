'use client';

import { useState } from 'react';
import { QUERY_SCHEDULER_POLICY } from '@scandrix/shared-types';
import { useRouter } from 'next/navigation';
import { CheckCircle2, Loader2, ShieldCheck, ShieldX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/toast';
import {
  approveQueryExecution,
  rejectQueryExecution,
  type DbEnvironment,
  type QueryRiskLevel,
} from '@/lib/api-client';

/**
 * DEVOPS approve / reject UI for a PENDING_APPROVAL execution. Approve flips
 * to QUEUED + enqueues; the schedule input lets the reviewer push it into an
 * off-peak window. Reject requires a reason that's surfaced back to the
 * submitter on their execution detail page.
 *
 * Phase 4 step-up: HIGH/CRITICAL approvals additionally prompt the reviewer
 * for a fresh 6-digit TOTP code right here in the confirm dialog. Session
 * auth is enough for everything else; the second factor only kicks in for
 * the riskiest changes.
 */
export function ApprovalActions({
  executionId,
  defaultScheduledAt,
  defaultChunkSize,
  riskLevel,
  targetEnvironment,
}: {
  executionId: string;
  defaultScheduledAt: string | null;
  defaultChunkSize: number | null;
  riskLevel: QueryRiskLevel;
  targetEnvironment?: DbEnvironment;
}) {
  const router = useRouter();
  const isStagingTarget = targetEnvironment === 'STAGING';
  const requiresSchedule = riskLevel === 'HIGH' && !isStagingTarget;
  const requiresChunking = !isStagingTarget && (riskLevel === 'MEDIUM' || riskLevel === 'HIGH');
  const requiresStepUpTotp =
    !isStagingTarget && (riskLevel === 'HIGH' || riskLevel === 'CRITICAL');
  const [scheduledAt, setScheduledAt] = useState(
    defaultScheduledAt ? toLocalInput(defaultScheduledAt) : '',
  );
  const [chunkSize, setChunkSize] = useState(
    String(defaultChunkSize ?? QUERY_SCHEDULER_POLICY.defaultChunkSize),
  );
  const [stepUpCode, setStepUpCode] = useState('');
  const [reason, setReason] = useState('');
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [confirmReject, setConfirmReject] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onApprove() {
    setBusy(true);
    try {
      await approveQueryExecution(executionId, {
        scheduledAt: scheduledAt ? new Date(scheduledAt).toISOString() : undefined,
        stepUpTotpCode: requiresStepUpTotp ? stepUpCode : undefined,
        chunkSize: requiresChunking ? Number(chunkSize) : undefined,
      });
      toast({
        tone: 'success',
        title: 'Approved',
        description: scheduledAt
          ? `Will run at ${new Date(scheduledAt).toLocaleString()}.`
          : 'Enqueued for execution after the 60s grace window.',
      });
      router.refresh();
      setConfirmApprove(false);
      // Clear the code so it doesn't sit in memory after a successful action.
      setStepUpCode('');
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Approval failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
      // Bad TOTP → clear the box so the user types fresh, not the rejected one.
      if (err instanceof Error && /step-up|code/i.test(err.message)) {
        setStepUpCode('');
      }
    } finally {
      setBusy(false);
    }
  }

  async function onReject() {
    setBusy(true);
    try {
      await rejectQueryExecution(executionId, reason);
      toast({ tone: 'success', title: 'Submission rejected', description: 'The submitter has been notified.' });
      router.refresh();
      setConfirmReject(false);
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Reject failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
    } finally {
      setBusy(false);
    }
  }

  const chunkSizeNumber = Number(chunkSize);
  const chunkSizeOk =
    !requiresChunking ||
    (Number.isInteger(chunkSizeNumber) &&
      chunkSizeNumber >= QUERY_SCHEDULER_POLICY.minChunkSize &&
      chunkSizeNumber <= QUERY_SCHEDULER_POLICY.maxChunkSize);
  const canApprove =
    (!requiresSchedule || !!scheduledAt) &&
    (!requiresStepUpTotp || stepUpCode.length === 6) &&
    chunkSizeOk;

  return (
    <Card className="border-primary/40 bg-primary/5">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-primary">
          <CheckCircle2 className="h-4 w-4" />
          Review submission
        </CardTitle>
        <CardDescription>
          The submitter is waiting on your call. Approve to enqueue the SQL against the target DB,
          or reject with a reason they can act on.
          {requiresStepUpTotp && (
            <span className="mt-1.5 block text-amber-700 dark:text-amber-300">
              <ShieldCheck className="mb-0.5 mr-1 inline h-3 w-3" />
              {riskLevel}-risk approvals require a fresh authenticator code below.
            </span>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="schedule">
            Run window {requiresSchedule ? <span className="text-destructive">*</span> : '(optional)'}
          </Label>
          <Input
            id="schedule"
            type="datetime-local"
            value={scheduledAt}
            onChange={(e) => setScheduledAt(e.target.value)}
            className="md:max-w-sm"
            disabled={busy}
          />
          <p className="text-[11px] text-muted-foreground">
            {requiresSchedule
              ? 'HIGH-risk submissions must be scheduled for an off-peak window.'
              : 'Leave blank for "run now" — applies the 60s grace window so it can still be cancelled.'}
          </p>
        </div>

        {requiresChunking && (
          <div className="space-y-1.5">
            <Label htmlFor="chunk-size">
              Chunk size
            </Label>
            <Input
              id="chunk-size"
              type="number"
              min={QUERY_SCHEDULER_POLICY.minChunkSize}
              max={QUERY_SCHEDULER_POLICY.maxChunkSize}
              step={1000}
              value={chunkSize}
              onChange={(e) => setChunkSize(e.target.value)}
              className="md:max-w-xs"
              disabled={busy}
            />
            <p className="text-[11px] text-muted-foreground">
              Default 10,000 rows. Allowed range: 1,000–50,000.
            </p>
          </div>
        )}

        {requiresStepUpTotp && (
          <div className="space-y-1.5 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
            <Label htmlFor="stepup" className="flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-amber-700 dark:text-amber-300" />
              Step-up authentication <span className="text-destructive">*</span>
            </Label>
            <Input
              id="stepup"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              value={stepUpCode}
              onChange={(e) => setStepUpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="123456"
              className="md:max-w-xs text-center text-lg tracking-[0.5em]"
              disabled={busy}
            />
            <p className="text-[11px] text-muted-foreground">
              Enter the current 6-digit code from your authenticator app. Required for {riskLevel}-risk
              approvals — verified server-side against your TOTP secret before the SQL is enqueued.
            </p>
          </div>
        )}

        <div className="flex flex-wrap gap-2 border-t border-border/60 pt-4">
          <Button
            variant="gradient"
            size="lg"
            onClick={() => setConfirmApprove(true)}
            disabled={busy || !canApprove}
          >
            {busy ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" /> Working…
              </>
            ) : (
              <>
                <CheckCircle2 className="h-4 w-4" /> Approve &amp; enqueue
              </>
            )}
          </Button>
          <Button variant="outline" size="lg" onClick={() => setConfirmReject(true)} disabled={busy}>
            <ShieldX className="h-4 w-4" /> Reject
          </Button>
        </div>
      </CardContent>

      <ConfirmDialog
        open={confirmApprove}
        onOpenChange={(o) => !busy && setConfirmApprove(o)}
        busy={busy}
        title="Approve this submission?"
        description={
          <div className="space-y-1.5">
            <p>
              {scheduledAt
                ? `This SQL will run against the target database at ${new Date(scheduledAt).toLocaleString()}.`
                : 'This SQL will run against the target database after the 60s grace window.'}
            </p>
            {requiresStepUpTotp && (
              <p className="text-xs text-amber-700 dark:text-amber-300">
                Your step-up code will be verified before the SQL is enqueued.
              </p>
            )}
          </div>
        }
        confirmLabel="Approve & enqueue"
        onConfirm={onApprove}
      />

      <ConfirmDialog
        open={confirmReject}
        onOpenChange={(o) => !busy && setConfirmReject(o)}
        destructive
        busy={busy}
        title="Reject with a reason?"
        description={
          <div className="space-y-2">
            <p>The reason will be visible to the submitter on their execution detail page.</p>
            <textarea
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g., this needs to be split into smaller batches first; please add a WHERE clause and resubmit."
              className="w-full resize-none rounded-lg border border-border bg-card px-3 py-2 text-sm transition-colors focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15"
            />
          </div>
        }
        confirmLabel="Reject submission"
        onConfirm={onReject}
      />
    </Card>
  );
}

// `datetime-local` requires the YYYY-MM-DDTHH:mm format in the user's local
// timezone. Strip seconds and timezone from the ISO string we get from the
// server.
function toLocalInput(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
