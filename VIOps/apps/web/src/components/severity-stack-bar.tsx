import { cn } from '@/lib/utils';
import {
  SEVERITIES,
  SEVERITY_DOT,
  SEVERITY_SOLID,
  type Severity,
} from './severity-tokens';

export type { Severity };

interface Props {
  counts: Partial<Record<Severity, number>> | null | undefined;
  showLegend?: boolean;
  showTotal?: boolean;
  totalLabel?: string;
  className?: string;
}

export function SeverityStackBar({
  counts,
  showLegend = true,
  showTotal = false,
  totalLabel = 'findings',
  className,
}: Props) {
  const safe = counts ?? {};
  const total = SEVERITIES.reduce((sum, s) => sum + (safe[s] ?? 0), 0);

  return (
    <div className={cn('space-y-2', className)}>
      {showTotal && (
        <div className="flex items-baseline gap-1.5">
          <span className="text-2xl font-semibold tracking-tight text-foreground">
            {total.toLocaleString()}
          </span>
          <span className="text-xs text-muted-foreground">{totalLabel}</span>
        </div>
      )}

      <div
        role="img"
        aria-label={`Severity breakdown — total ${total}`}
        className="flex h-1.5 overflow-hidden rounded-full bg-muted"
      >
        {total === 0 ? (
          <div className="h-full w-full" />
        ) : (
          SEVERITIES.map((s) => {
            const v = safe[s] ?? 0;
            if (v === 0) return null;
            const pct = (v / total) * 100;
            return (
              <div
                key={s}
                className={cn('h-full transition-all', SEVERITY_SOLID[s])}
                style={{ width: `${pct}%` }}
                title={`${s}: ${v}`}
              />
            );
          })
        )}
      </div>

      {showLegend && total > 0 && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] uppercase tracking-wider text-muted-foreground">
          {SEVERITIES.filter((s) => (safe[s] ?? 0) > 0).map((s) => (
            <span key={s} className="inline-flex items-center gap-1.5">
              <span className={cn('h-1.5 w-1.5 rounded-full', SEVERITY_DOT[s])} />
              <span className="font-semibold text-foreground/70">{s}</span>
              <span>{safe[s]}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
