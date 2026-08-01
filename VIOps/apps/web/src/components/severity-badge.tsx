import { cn } from '@/lib/utils';
import { SEVERITY_INLINE, type Severity } from './severity-tokens';

const LABEL: Record<Severity, string> = {
  CRITICAL: 'Critical',
  HIGH: 'High',
  MEDIUM: 'Medium',
  LOW: 'Low',
  INFO: 'Info',
};

/**
 * Per-finding severity badge. Uses the shared tonal palette so the row badge,
 * the inline rollup chips, the stack-bar, and the filter chips all stay in
 * lockstep when the palette is edited.
 */
export function SeverityBadge({ severity }: { severity: Severity }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider',
        SEVERITY_INLINE[severity],
      )}
    >
      {LABEL[severity]}
    </span>
  );
}
