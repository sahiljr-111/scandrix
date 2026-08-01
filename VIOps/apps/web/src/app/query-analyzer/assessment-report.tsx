'use client';

import { useEffect, useState } from 'react';
import { QUERY_SCHEDULER_POLICY } from '@scandrix/shared-types';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Code,
  Gauge,
  Loader2,
  Play,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/toast';
import { SEVERITY_INLINE } from '@/components/severity-tokens';
import { cn } from '@/lib/utils';
import {
  executeAssessment,
  getNextScheduleSlot,
  submitAssessmentForReview,
  type QueryAssessment,
  type QueryAssessmentIssue,
  type QueryRiskLevel,
  type UserRole,
} from '@/lib/api-client';

const HIGH_RISK: QueryRiskLevel[] = ['MEDIUM', 'HIGH', 'CRITICAL'];

/**
 * Converts an ISO timestamp into the `YYYY-MM-DDTHH:mm` wall-clock format the
 * native `datetime-local` input expects. Always renders in the browser's
 * local TZ — which is what the user sees in the picker.
 */
function toLocalInputValue(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function AssessmentReport({
  assessment,
  role,
  onScheduled,
}: {
  assessment: QueryAssessment;
  role: UserRole;
  onScheduled: (executionId: string) => void;
}) {
  if (assessment.errorMessage) {
    return (
      <Card className="border-destructive/30 bg-destructive/5">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="h-4 w-4" />
            Analysis failed
          </CardTitle>
          <CardDescription>{assessment.errorMessage}</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <SummaryCard assessment={assessment} />
      <SqlPanels assessment={assessment} />
      <IssuesPanel issues={assessment.issues} />
      <ExecutionPanel assessment={assessment} role={role} onScheduled={onScheduled} />
    </div>
  );
}

function SummaryCard({ assessment }: { assessment: QueryAssessment }) {
  const riskTone = riskToneClass(assessment.riskLevel);
  return (
    <Card className={cn('overflow-hidden border-l-4', riskTone.border)}>
      <CardHeader className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className={cn('flex h-10 w-10 items-center justify-center rounded-xl', riskTone.icon)}>
              {assessment.riskLevel === 'SAFE' ? (
                <CheckCircle2 className="h-5 w-5" />
              ) : (
                <AlertTriangle className="h-5 w-5" />
              )}
            </div>
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2 text-lg">
                Assessment
                <RiskBadge level={assessment.riskLevel} />
                <Badge variant="outline" className="gap-1">
                  <Gauge className="h-3 w-3" />
                  Safety {assessment.safetyScore}/100
                </Badge>
              </CardTitle>
              {assessment.intent && (
                <CardDescription>
                  <strong className="text-foreground">User intent:</strong> {assessment.intent}
                </CardDescription>
              )}
            </div>
          </div>
          {assessment.aiProvider && (
            <Badge variant="outline" className="gap-1 text-[10px]">
              <Sparkles className="h-2.5 w-2.5" />
              {assessment.aiProvider} · {assessment.aiModel}
            </Badge>
          )}
        </div>

        {/* Safety meter */}
        <div className="space-y-1">
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className={cn('h-full rounded-full transition-all', safetyBarColor(assessment.safetyScore))}
              style={{ width: `${assessment.safetyScore}%` }}
            />
          </div>
        </div>
      </CardHeader>

      <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Field label="Execution recommendation" value={assessment.executionRecommendation} />
        <Field label="Suggested window" value={assessment.suggestedWindow} />
        <Field
          label="Estimated impact"
          value={
            assessment.estimatedImpact
              ? `${assessment.estimatedImpact.lockRisk} lock · ${formatRows(
                  assessment.estimatedImpact.tableRowCount,
                )} rows`
              : null
          }
        />
        <div className="sm:col-span-3">
          <Field label="Monitoring notes" value={assessment.monitoringNotes} />
        </div>
      </CardContent>
    </Card>
  );
}

function SqlPanels({ assessment }: { assessment: QueryAssessment }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Code className="h-4 w-4 text-primary" />
          SQL
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <SqlBlock
          label="Generated / analyzed SQL"
          sql={assessment.generatedSql}
          variant="primary"
        />
        {assessment.optimizedSql && assessment.optimizedSql !== assessment.generatedSql && (
          <SqlBlock
            label="Optimized production-safe version"
            sql={assessment.optimizedSql}
            variant="success"
          />
        )}
        {assessment.rollbackSql && (
          <SqlBlock
            label="Rollback SQL"
            hint="review-only · never auto-executed"
            sql={assessment.rollbackSql}
            variant="warning"
          />
        )}
      </CardContent>
    </Card>
  );
}

function IssuesPanel({ issues }: { issues: QueryAssessmentIssue[] }) {
  if (issues.length === 0) {
    return (
      <Card className="border-success/40 bg-success/5">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-success">
            <CheckCircle2 className="h-4 w-4" />
            No issues detected
          </CardTitle>
          <CardDescription>
            The validator did not find any production-safety concerns against the live schema.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const sorted = [...issues].sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-warning" />
          Issues detected
          <Badge variant="outline">{issues.length}</Badge>
        </CardTitle>
        <CardDescription>Each issue contributes to the risk level and safety score.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2.5">
        {sorted.map((i) => (
          <div
            key={i.id}
            className="rounded-lg border border-border/70 bg-card p-3.5 transition-colors hover:border-border"
          >
            <div className="flex flex-wrap items-center gap-2">
              <SeverityPill severity={i.severity} />
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                {i.category}
              </code>
              {i.tableName && (
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                  {i.tableName}
                </code>
              )}
              {i.columnName && (
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                  col: {i.columnName}
                </code>
              )}
            </div>
            <div className="mt-2 text-sm">{i.message}</div>
            <div className="mt-1.5 text-xs text-muted-foreground">
              <strong className="text-foreground">Recommendation:</strong> {i.recommendation}
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function ExecutionPanel({
  assessment,
  role,
  onScheduled,
}: {
  assessment: QueryAssessment;
  role: UserRole;
  onScheduled: (executionId: string) => void;
}) {
  const isCritical = assessment.riskLevel === 'CRITICAL';
  const isStagingTarget = assessment.targetDb?.environment === 'STAGING';
  const requiresSchedule = assessment.riskLevel === 'HIGH' && !isStagingTarget;
  const requiresApproval = HIGH_RISK.includes(assessment.riskLevel);
  const requiresChunking =
    !isStagingTarget && (assessment.riskLevel === 'MEDIUM' || assessment.riskLevel === 'HIGH');
  // NORMAL users always go through Submit-for-Review. DEVOPS executes directly.
  const isNormal = role === 'NORMAL';
  // Phase 4 step-up: DEVOPS direct-execute of HIGH risk requires a fresh
  // TOTP code (CRITICAL is blocked above; NORMAL never reaches this branch).
  // The server-side rule is identical — UI mirrors it so we don't submit
  // and bounce.
  const requiresStepUpTotp = !isNormal && assessment.riskLevel === 'HIGH' && !isStagingTarget;

  const [scheduledAt, setScheduledAt] = useState('');
  const [chunkSize, setChunkSize] = useState(String(QUERY_SCHEDULER_POLICY.defaultChunkSize));
  const [approvalNote, setApprovalNote] = useState('');
  const [stepUpCode, setStepUpCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [occupiedSlots, setOccupiedSlots] = useState<
    Array<{ scheduledAt: string; status: string }>
  >([]);

  // For HIGH/MEDIUM/CRITICAL, fetch the next free 1h slot on this DB and
  // pre-fill the picker. The developer can still change it before submit —
  // the conflict-check on the server will reject if the new time collides
  // with another query on the same DB and surface the next free slot.
  useEffect(() => {
    if (isCritical) return;
    if (isStagingTarget) return;
    if (!HIGH_RISK.includes(assessment.riskLevel)) return;
    let cancelled = false;
    getNextScheduleSlot(assessment.targetDbId)
      .then((res) => {
        if (cancelled) return;
        // Only pre-fill if the user hasn't already typed something — never
        // clobber their input.
        setScheduledAt((current) => current || toLocalInputValue(res.suggestedAt));
        setOccupiedSlots(res.occupied);
      })
      .catch(() => {
        // Best-effort pre-fill. If the suggest endpoint fails, leave the
        // picker empty; the user can pick manually and the server will still
        // enforce the conflict window at submit time.
      });
    return () => {
      cancelled = true;
    };
  }, [assessment.targetDbId, assessment.riskLevel, isCritical, isStagingTarget]);

  async function submitExecution(immediate: boolean) {
    setSubmitting(true);
    setError(null);
    try {
      const payload = {
        ...(immediate ? {} : scheduledAt ? { scheduledAt: new Date(scheduledAt).toISOString() } : {}),
        ...(approvalNote ? { approvalNote } : {}),
        ...(requiresChunking ? { chunkSize: Number(chunkSize) } : {}),
        ...(requiresStepUpTotp ? { stepUpTotpCode: stepUpCode } : {}),
      };
      const exec = isNormal
        ? await submitAssessmentForReview(assessment.id, payload)
        : await executeAssessment(assessment.id, payload);
      toast({
        tone: 'success',
        title: isNormal ? 'Submitted for review' : 'Execution scheduled',
        description: isNormal
          ? 'A DEVOPS reviewer has been notified. You can track status from the execution detail page.'
          : immediate
            ? 'Will start after the 60s grace window. Cancel from the execution page if needed.'
            : `Queued for ${new Date(scheduledAt).toLocaleString()}.`,
      });
      onScheduled(exec.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to submit execution.';
      setError(message);
      toast({
        tone: 'error',
        title: isNormal ? 'Could not submit for review' : 'Could not schedule execution',
        description: message,
      });
      setSubmitting(false);
    }
  }

  if (isCritical) {
    return (
      <Card className="border-destructive/30 bg-destructive/5">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-destructive">
            <ShieldAlert className="h-4 w-4" /> Execution blocked
          </CardTitle>
          <CardDescription>
            Scandrix refuses to execute CRITICAL queries. Resolve the issues, run an optimized
            version, or split into smaller safer operations.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const approvalOk = !requiresApproval || approvalNote.trim().length >= 10;
  const stepUpOk = !requiresStepUpTotp || stepUpCode.length === 6;
  const chunkSizeNumber = Number(chunkSize);
  const chunkSizeOk =
    !requiresChunking ||
    (Number.isInteger(chunkSizeNumber) &&
      chunkSizeNumber >= QUERY_SCHEDULER_POLICY.minChunkSize &&
      chunkSizeNumber <= QUERY_SCHEDULER_POLICY.maxChunkSize);
  // For NORMAL users the schedule field is the *requested* window the
  // reviewer should consider, optional unless HIGH risk. The submit button
  // is allowed without a scheduledAt for non-HIGH.
  const canSubmit =
    !submitting &&
    approvalOk &&
    stepUpOk &&
    chunkSizeOk &&
    (isNormal ? (requiresSchedule ? !!scheduledAt : true) : true);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Wrench className="h-4 w-4 text-primary" />
          {isNormal ? 'Submit for review' : 'Execution'}
        </CardTitle>
        <CardDescription>
          {isNormal
            ? 'A DEVOPS reviewer will see this query, the static-validator assessment, and the justification you provide below. Once approved it will be executed against the target database.'
            : assessment.executionRecommendation}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {requiresApproval && (
          <div className="space-y-1.5">
            <Label htmlFor="approval">
              {isNormal ? 'Justification for reviewer' : 'Approval note'}{' '}
              <span className="text-destructive">*</span>{' '}
              <span className="text-xs font-normal text-muted-foreground">(min 10 chars)</span>
            </Label>
            <textarea
              id="approval"
              rows={2}
              value={approvalNote}
              onChange={(e) => setApprovalNote(e.target.value)}
              placeholder={
                isNormal
                  ? 'Why does this need to run? What ticket / bug does it address? Anyone on standby?'
                  : "Why is this query worth running despite the risks? Who's on standby?"
              }
              className="w-full resize-none rounded-lg border border-border bg-card px-3 py-2 text-sm transition-colors focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15"
            />
          </div>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="schedule" className="flex items-center gap-1.5">
            <Calendar className="h-3.5 w-3.5" />
            {isNormal ? 'Requested window' : 'Schedule for'}{' '}
            {requiresSchedule ? <span className="text-destructive">*</span> : '(optional)'}
          </Label>
          <Input
            id="schedule"
            type="datetime-local"
            value={scheduledAt}
            onChange={(e) => setScheduledAt(e.target.value)}
            className="md:max-w-sm"
          />
          {assessment.suggestedWindow && (
            <p className="text-xs text-muted-foreground">{assessment.suggestedWindow}</p>
          )}
          {!isStagingTarget && HIGH_RISK.includes(assessment.riskLevel) && occupiedSlots.length > 0 && (
            <p className="text-[11px] leading-snug text-muted-foreground">
              Already scheduled on this database (queries must be ≥1 hour apart):{' '}
              {occupiedSlots
                .slice(0, 5)
                .map((s) => new Date(s.scheduledAt).toLocaleString())
                .join(' · ')}
              {occupiedSlots.length > 5 && ` · +${occupiedSlots.length - 5} more`}
            </p>
          )}
        </div>

        {requiresChunking && (
          <div className="space-y-1.5">
            <Label htmlFor="chunk-size" className="flex items-center gap-1.5">
              <Gauge className="h-3.5 w-3.5" />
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
              disabled={submitting}
            />
            <p className="text-[11px] text-muted-foreground">
              Default 10,000 rows. Allowed range: 1,000–50,000.
            </p>
          </div>
        )}

        {requiresStepUpTotp && (
          <div className="space-y-1.5 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
            <Label htmlFor="stepup-execute" className="flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-amber-700 dark:text-amber-300" />
              Step-up authentication <span className="text-destructive">*</span>
            </Label>
            <Input
              id="stepup-execute"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              value={stepUpCode}
              onChange={(e) => setStepUpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="123456"
              className="md:max-w-xs text-center text-lg tracking-[0.5em]"
              disabled={submitting}
            />
            <p className="text-[11px] text-muted-foreground">
              HIGH-risk executions require the current 6-digit code from your authenticator app, on
              top of your session login. Verified server-side before the SQL is enqueued.
            </p>
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex flex-wrap items-stretch gap-3 border-t border-border/60 pt-4">
          {isNormal ? (
            /* Single action for NORMAL users: submit for review. The reviewer
               decides whether to execute immediately or push to a window. */
            <div className="flex flex-col gap-1">
              <Button
                variant="gradient"
                size="lg"
                onClick={() => submitExecution(!scheduledAt)}
                disabled={!canSubmit}
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" /> Submitting…
                  </>
                ) : (
                  <>
                    <Send className="h-4 w-4" /> Submit for review
                  </>
                )}
              </Button>
              <p className="text-[11px] leading-snug text-muted-foreground">
                A DEVOPS reviewer will approve, schedule, or reject this submission.
              </p>
            </div>
          ) : (
            <>
              {!requiresSchedule && (
                <div className="flex flex-col gap-1">
                  <Button
                    variant="gradient"
                    size="lg"
                    onClick={() => submitExecution(true)}
                    disabled={submitting || !approvalOk}
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" /> Submitting…
                      </>
                    ) : (
                      <>
                        <Play className="h-4 w-4" /> Execute now
                      </>
                    )}
                  </Button>
                  <p className="text-[11px] leading-snug text-muted-foreground">
                    60s grace window · cancellable
                  </p>
                </div>
              )}
              <div className="flex flex-col gap-1">
                <Button
                  variant="outline"
                  size="lg"
                  onClick={() => submitExecution(false)}
                  disabled={submitting || !scheduledAt || !approvalOk}
                >
                  <Calendar className="h-4 w-4" /> Schedule
                </Button>
                <p className="text-[11px] leading-snug text-muted-foreground">
                  {requiresSchedule
                    ? 'HIGH risk — must be scheduled for an off-peak window'
                    : 'Run later in a chosen window'}
                </p>
              </div>
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function Field({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="space-y-1">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="text-sm">{value ?? '—'}</div>
    </div>
  );
}

function SqlBlock({
  label,
  sql,
  hint,
  variant,
}: {
  label: string;
  sql: string;
  hint?: string;
  variant: 'primary' | 'success' | 'warning';
}) {
  const tone =
    variant === 'success'
      ? 'border-success/30'
      : variant === 'warning'
        ? 'border-warning/30'
        : 'border-border';
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2 text-xs">
        <span className="font-semibold text-foreground">{label}</span>
        {hint && <span className="text-muted-foreground">· {hint}</span>}
      </div>
      <pre
        className={cn(
          'overflow-x-auto whitespace-pre-wrap rounded-lg border bg-muted/30 px-4 py-3 font-mono text-xs leading-relaxed',
          tone,
        )}
      >
        {sql}
      </pre>
    </div>
  );
}

function RiskBadge({ level }: { level: QueryRiskLevel }) {
  switch (level) {
    case 'SAFE':
      return <Badge variant="success">SAFE</Badge>;
    case 'LOW':
      return <Badge variant="secondary">LOW</Badge>;
    case 'MEDIUM':
      return <Badge variant="warning">MEDIUM</Badge>;
    case 'HIGH':
      return <Badge variant="destructive">HIGH</Badge>;
    case 'CRITICAL':
      return <Badge variant="destructive">CRITICAL</Badge>;
  }
}

function SeverityPill({ severity }: { severity: QueryAssessmentIssue['severity'] }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider',
        SEVERITY_INLINE[severity],
      )}
    >
      {severity}
    </span>
  );
}

function severityRank(s: QueryAssessmentIssue['severity']): number {
  return { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, INFO: 4 }[s];
}

function formatRows(n: number | null): string {
  if (n === null) return 'unknown';
  if (n >= 1_000_000) return `~${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `~${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function riskToneClass(level: QueryRiskLevel): { border: string; icon: string } {
  switch (level) {
    case 'SAFE':
      return { border: 'border-l-success', icon: 'bg-success/10 text-success' };
    case 'LOW':
      return { border: 'border-l-muted-foreground', icon: 'bg-muted text-muted-foreground' };
    case 'MEDIUM':
      return { border: 'border-l-warning', icon: 'bg-warning/15 text-amber-700 dark:text-amber-300' };
    case 'HIGH':
      return { border: 'border-l-destructive', icon: 'bg-destructive/10 text-destructive' };
    case 'CRITICAL':
      return { border: 'border-l-destructive', icon: 'bg-destructive/10 text-destructive' };
  }
}

function safetyBarColor(score: number): string {
  if (score >= 80) return 'bg-success';
  if (score >= 60) return 'bg-warning';
  return 'bg-destructive';
}
