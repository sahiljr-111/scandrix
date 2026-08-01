import * as React from 'react';
import { type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

type Tone = 'primary' | 'success' | 'warning' | 'destructive' | 'neutral';

const toneClasses: Record<Tone, { bg: string; icon: string }> = {
  primary: { bg: 'bg-primary/10', icon: 'text-primary' },
  success: { bg: 'bg-success/10', icon: 'text-success' },
  warning: { bg: 'bg-warning/15', icon: 'text-amber-600 dark:text-amber-300' },
  destructive: { bg: 'bg-destructive/10', icon: 'text-destructive' },
  neutral: { bg: 'bg-muted', icon: 'text-muted-foreground' },
};

interface StatCardProps {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  icon?: LucideIcon;
  tone?: Tone;
  delta?: { value: string; direction: 'up' | 'down' | 'flat' };
  className?: string;
}

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'primary',
  delta,
  className,
}: StatCardProps) {
  const t = toneClasses[tone];
  return (
    <div
      className={cn(
        'group relative overflow-hidden rounded-xl border border-border/70 bg-card p-5 shadow-soft card-hover',
        className,
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {label}
          </div>
          <div className="text-3xl font-semibold tracking-tight text-foreground">{value}</div>
          {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
        </div>
        {Icon && (
          <div
            className={cn(
              'flex h-11 w-11 shrink-0 items-center justify-center rounded-xl',
              t.bg,
            )}
          >
            <Icon className={cn('h-5 w-5', t.icon)} />
          </div>
        )}
      </div>
      {delta && (
        <div className="mt-3 flex items-center gap-1.5 text-xs">
          <span
            className={cn(
              'inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium',
              delta.direction === 'up' && 'bg-success/10 text-success',
              delta.direction === 'down' && 'bg-destructive/10 text-destructive',
              delta.direction === 'flat' && 'bg-muted text-muted-foreground',
            )}
          >
            {delta.direction === 'up' && '↗'}
            {delta.direction === 'down' && '↘'}
            {delta.direction === 'flat' && '→'}
            {delta.value}
          </span>
        </div>
      )}
    </div>
  );
}
