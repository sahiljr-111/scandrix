import { cn } from '@/lib/utils';
import {
  SEVERITIES,
  SEVERITY_CHIP_ACTIVE,
  SEVERITY_COUNT_SOLID,
  SEVERITY_DOT,
  type Severity,
} from './severity-tokens';

export type { Severity };

interface Props {
  counts: Partial<Record<Severity, number>> | null;
  selected: Severity[];
  onToggle: (s: Severity) => void;
  className?: string;
}

export function SeverityChipGroup({ counts, selected, onToggle, className }: Props) {
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      {SEVERITIES.map((s) => {
        const active = selected.includes(s);
        const count = counts?.[s] ?? 0;
        return (
          <button
            key={s}
            type="button"
            onClick={() => onToggle(s)}
            aria-pressed={active}
            className={cn(
              'group inline-flex h-9 items-center gap-2 rounded-lg border px-3 text-xs font-semibold uppercase tracking-wider transition-all duration-150',
              active
                ? SEVERITY_CHIP_ACTIVE[s] + ' shadow-soft'
                : 'border-border bg-card text-muted-foreground hover:border-foreground/20 hover:text-foreground',
            )}
          >
            <span
              className={cn(
                'h-2 w-2 shrink-0 rounded-full transition-opacity',
                SEVERITY_DOT[s],
                !active && 'opacity-40 group-hover:opacity-100',
              )}
            />
            {s}
            <span
              className={cn(
                'inline-flex h-5 min-w-[1.5rem] items-center justify-center rounded-md px-1.5 text-[10px] font-bold tabular-nums',
                active ? SEVERITY_COUNT_SOLID[s] : 'bg-muted text-muted-foreground',
              )}
            >
              {count}
            </span>
          </button>
        );
      })}
    </div>
  );
}
