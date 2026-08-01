/**
 * Shared severity color tokens. Every place that styles a severity (chip,
 * badge, stack bar, rollup pill) imports from here so the palette stays
 * consistent and a single edit re-themes the whole product.
 *
 * Palette convention:
 *   CRITICAL → red (most urgent)
 *   HIGH     → deep amber/orange
 *   MEDIUM   → light amber
 *   LOW      → green (low concern, all-clear)
 *   INFO     → slate-blue (informational)
 */

export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';

export const SEVERITIES: Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];

/**
 * Hex (Tailwind class) tokens for the stacked bar segments + dots. Tints used
 * for chips/pills are derived from the same hues via opacity utilities so the
 * visual palette stays in lockstep.
 */
export const SEVERITY_DOT: Record<Severity, string> = {
  CRITICAL: 'bg-red-500',
  HIGH: 'bg-orange-500',
  MEDIUM: 'bg-amber-400',
  LOW: 'bg-emerald-500',
  INFO: 'bg-sky-400',
};

/**
 * Solid background tokens used inside count-badges of an active chip and as
 * the segments of the stack-bar.
 */
export const SEVERITY_SOLID: Record<Severity, string> = {
  CRITICAL: 'bg-red-500',
  HIGH: 'bg-orange-500',
  MEDIUM: 'bg-amber-400',
  LOW: 'bg-emerald-500',
  INFO: 'bg-sky-400',
};

/**
 * Tinted pill style for active filter chips. Each entry is the full class
 * string applied when the chip is selected (border + bg + text). Inactive
 * chips use a neutral card pill, so no `idle` token is needed here.
 */
export const SEVERITY_CHIP_ACTIVE: Record<Severity, string> = {
  CRITICAL: 'border-red-500/40 bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300',
  HIGH: 'border-orange-500/40 bg-orange-50 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300',
  MEDIUM:
    'border-amber-400/50 bg-amber-50 text-amber-800 dark:bg-amber-400/15 dark:text-amber-300',
  LOW: 'border-emerald-500/40 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
  INFO: 'border-sky-400/40 bg-sky-50 text-sky-700 dark:bg-sky-400/15 dark:text-sky-300',
};

/**
 * Same tones but tuned for the small inline rollup pill (per-table summary).
 * Slightly higher contrast text so a row of these chips reads at a distance.
 */
export const SEVERITY_INLINE: Record<Severity, string> = {
  CRITICAL: 'border-red-300/70 bg-red-50 text-red-700 dark:border-red-700/50 dark:bg-red-500/15 dark:text-red-300',
  HIGH: 'border-orange-300/70 bg-orange-50 text-orange-700 dark:border-orange-700/50 dark:bg-orange-500/15 dark:text-orange-300',
  MEDIUM:
    'border-amber-300/70 bg-amber-50 text-amber-800 dark:border-amber-700/50 dark:bg-amber-400/15 dark:text-amber-300',
  LOW: 'border-emerald-300/70 bg-emerald-50 text-emerald-700 dark:border-emerald-700/50 dark:bg-emerald-500/15 dark:text-emerald-300',
  INFO: 'border-sky-300/70 bg-sky-50 text-sky-700 dark:border-sky-700/50 dark:bg-sky-400/15 dark:text-sky-300',
};

/**
 * Used by the count badge inside an active chip — solid severity color with
 * white text. Keeps the count number readable inside the tinted chip body.
 */
export const SEVERITY_COUNT_SOLID: Record<Severity, string> = {
  CRITICAL: 'bg-red-500 text-white',
  HIGH: 'bg-orange-500 text-white',
  MEDIUM: 'bg-amber-500 text-white',
  LOW: 'bg-emerald-500 text-white',
  INFO: 'bg-sky-500 text-white',
};
