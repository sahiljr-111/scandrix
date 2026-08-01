'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  Code,
  Database,
  Loader2,
  Send,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import {
  analyzeQuery,
  type QueryAnalyzerTargetDb,
  type QueryAssessment,
  type QueryAssessmentMode,
  type UserRole,
} from '@/lib/api-client';
import { AssessmentReport } from './assessment-report';

export function QueryAnalyzerClient({
  targets,
  role,
}: {
  targets: QueryAnalyzerTargetDb[];
  role: UserRole;
}) {
  const router = useRouter();
  const initialTarget =
    targets.find((t) => t.latestSnapshot !== null)?.id ?? targets[0]?.id ?? '';
  const [targetDbId, setTargetDbId] = useState(initialTarget);
  const [mode, setMode] = useState<QueryAssessmentMode>('NL');
  const [input, setInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [assessment, setAssessment] = useState<QueryAssessment | null>(null);

  const selectedTarget = targets.find((t) => t.id === targetDbId);
  const canSubmit = !!targetDbId && input.trim().length > 0 && !submitting;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    setAssessment(null);
    try {
      const result = await analyzeQuery({
        targetDbId,
        mode,
        input: input.trim(),
      });
      setAssessment(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Analyze failed.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <Card className="overflow-hidden">
        {/* Hero strip with mode tabs — mode lives outside the form grid so the
            target/textarea layout is consistent across modes and there's no
            height-mismatch with sibling controls. */}
        <div className="border-b border-border/70 bg-gradient-to-r from-primary/5 via-transparent to-transparent px-6 py-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl gradient-primary text-white shadow-sm">
                <Sparkles className="h-5 w-5" />
              </div>
              <div className="space-y-0.5">
                <CardTitle>New analysis</CardTitle>
                <CardDescription>
                  Pick the target DB and submit. Validation runs against the live schema for the
                  referenced tables.
                </CardDescription>
              </div>
            </div>
            <ModeTabs value={mode} onChange={setMode} />
          </div>
        </div>

        <CardContent className="space-y-5 pt-6">
          <form onSubmit={onSubmit} className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor="target" className="flex items-center gap-1.5">
                <Database className="h-3.5 w-3.5" /> Target database
                <span className="text-destructive">*</span>
              </Label>
              <select
                id="target"
                value={targetDbId}
                onChange={(e) => setTargetDbId(e.target.value)}
                className="h-11 w-full rounded-lg border border-border bg-card px-3 text-sm transition-colors focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15"
              >
                {targets.map((t) => (
                  <option key={t.id} value={t.id} disabled={!t.latestSnapshot}>
                    {t.label} / {t.databaseName}
                    {!t.latestSnapshot ? ' (no snapshot)' : ''}
                  </option>
                ))}
              </select>
              {selectedTarget?.latestSnapshot && (
                <p className="text-xs text-muted-foreground">
                  Validating against snapshot of{' '}
                  <strong className="text-foreground">
                    {selectedTarget.latestSnapshot.tableCount}
                  </strong>{' '}
                  tables,{' '}
                  <strong className="text-foreground">
                    {selectedTarget.latestSnapshot.columnCount}
                  </strong>{' '}
                  columns.
                </p>
              )}
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="input">
                  {mode === 'NL' ? 'Describe what you want to do' : 'Paste your SQL'}
                </Label>
                <span className="text-[11px] text-muted-foreground">
                  {input.length} char{input.length === 1 ? '' : 's'}
                </span>
              </div>
              <textarea
                id="input"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                rows={mode === 'SQL' ? 8 : 4}
                placeholder={
                  mode === 'NL'
                    ? 'e.g., add a nullable column mobile_number varchar(100) to service_type'
                    : 'e.g., ALTER TABLE service_type ADD COLUMN mobile_number VARCHAR(100) NULL;'
                }
                className={cn(
                  'w-full resize-none rounded-lg border border-border bg-card px-3 py-2.5 text-sm transition-colors',
                  'placeholder:text-muted-foreground',
                  'focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15',
                  mode === 'SQL' && 'font-mono text-xs leading-relaxed',
                )}
              />
              <p className="text-xs text-muted-foreground">
                {mode === 'NL'
                  ? 'AI converts your request into SQL; the static validator scores risk and suggests improvements.'
                  : 'Validator parses the SQL and cross-references the live schema. AI is not used in this mode.'}
              </p>
            </div>

            {error && (
              <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-4">
              <Badge variant="outline" className="text-[10px]">
                {mode === 'NL' ? 'AI translation + static validation' : 'Static validation only'}
              </Badge>
              <Button type="submit" variant="gradient" size="lg" disabled={!canSubmit}>
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" /> Analyzing…
                  </>
                ) : (
                  <>
                    <Send className="h-4 w-4" /> Analyze
                  </>
                )}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {assessment && (
        <AssessmentReport
          assessment={assessment}
          role={role}
          onScheduled={(execId) => {
            router.push(`/query-analyzer/executions/${execId}`);
          }}
        />
      )}
    </div>
  );
}

function ModeTabs({
  value,
  onChange,
}: {
  value: QueryAssessmentMode;
  onChange: (m: QueryAssessmentMode) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Analysis mode"
      className="inline-flex h-11 items-center rounded-xl border border-border bg-card p-1 shadow-soft"
    >
      <ModeTabButton active={value === 'NL'} onClick={() => onChange('NL')}>
        <Wand2 className="h-3.5 w-3.5" /> Natural language
      </ModeTabButton>
      <ModeTabButton active={value === 'SQL'} onClick={() => onChange('SQL')}>
        <Code className="h-3.5 w-3.5" /> Existing SQL
      </ModeTabButton>
    </div>
  );
}

function ModeTabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        'inline-flex h-full items-center gap-1.5 rounded-lg px-3.5 text-sm font-medium transition-all',
        active
          ? 'bg-primary text-primary-foreground shadow-sm'
          : 'text-muted-foreground hover:bg-accent hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}
