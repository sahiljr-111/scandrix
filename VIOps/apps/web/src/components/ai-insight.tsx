'use client';

import { useCallback, useEffect, useState } from 'react';
import { Sparkles, ChevronDown, Loader2, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import {
  generateAiRecommendation,
  getCachedAiRecommendation,
  type AiFindingKind,
  type AiRecommendationResponse,
} from '@/lib/api-client';

/**
 * Inline AI-insight expander for a single finding.
 *
 * - On mount: loads the last stored insight from the API (survives page refresh).
 * - First open without cache: generates and stores a new insight.
 * - Refresh button: re-scans and replaces the stored insight.
 */
export function AiInsight({ kind, findingId }: { kind: AiFindingKind; findingId: string }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [cacheLoading, setCacheLoading] = useState(true);
  const [data, setData] = useState<AiRecommendationResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadCached = useCallback(async () => {
    setCacheLoading(true);
    try {
      const cached = await getCachedAiRecommendation(kind, findingId);
      if (cached) setData(cached);
    } catch {
      // Transient failure loading cache — user can still generate manually.
    } finally {
      setCacheLoading(false);
    }
  }, [kind, findingId]);

  useEffect(() => {
    void loadCached();
  }, [loadCached]);

  const generate = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await generateAiRecommendation(kind, findingId);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate AI insight.');
    } finally {
      setLoading(false);
    }
  }, [kind, findingId]);

  // Panel opened before cache fetch finished — generate once we know there's no save.
  useEffect(() => {
    if (!open || cacheLoading || data || loading || error) return;
    void generate();
  }, [open, cacheLoading, data, loading, error, generate]);

  async function toggle() {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
  }

  const hasStoredInsight = !!data && !data.errorMessage;

  return (
    <div
      className={cn(
        'mt-2 overflow-hidden rounded-lg border transition-all',
        open ? 'border-primary/30 bg-accent/40 shadow-soft' : 'border-border bg-card',
      )}
    >
      <button
        type="button"
        onClick={toggle}
        className={cn(
          'flex w-full items-center justify-between gap-2 px-3 py-2 text-xs font-medium transition-colors',
          open
            ? 'text-accent-foreground'
            : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
        )}
      >
        <span className="flex items-center gap-1.5">
          <span className="flex h-5 w-5 items-center justify-center rounded-md gradient-primary text-white shadow-sm">
            <Sparkles className="h-3 w-3" />
          </span>
          <span>AI insight</span>
          {hasStoredInsight && (
            <Badge variant="outline" className="ml-1 gap-1 text-[10px]">
              {data.provider} · {data.model}
            </Badge>
          )}
        </span>
        <ChevronDown
          className={cn('h-3.5 w-3.5 transition-transform duration-200', open && 'rotate-180')}
        />
      </button>

      {open && (
        <div className="space-y-3 border-t border-border/60 bg-card px-3 py-3 text-sm animate-fade-in">
          {(loading || (cacheLoading && !data)) && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {loading ? 'Scanning non-empty values from the drift table…' : 'Loading saved insight…'}
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive">
              <span className="flex-1">{error}</span>
              <button
                type="button"
                onClick={() => void generate()}
                className="font-semibold underline-offset-2 hover:underline"
              >
                Retry
              </button>
            </div>
          )}

          {data?.errorMessage && !loading && (
            <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive">
              <span className="flex-1">AI failed: {data.errorMessage}</span>
              <button
                type="button"
                onClick={() => void generate()}
                className="font-semibold underline-offset-2 hover:underline"
              >
                Retry
              </button>
            </div>
          )}

          {data && !data.errorMessage && !loading && (
            <>
              <p className="text-xs leading-relaxed text-foreground/90">{data.summary}</p>
              <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
                <div className="text-[10px] text-muted-foreground">
                  AI-generated · review-only · never auto-executed ·{' '}
                  <span className="font-mono">{data.outputTokens} output tokens</span>
                </div>
                <button
                  type="button"
                  onClick={() => void generate()}
                  disabled={loading}
                  className="inline-flex items-center gap-1 text-[10px] font-semibold text-primary hover:underline disabled:opacity-50"
                >
                  <RefreshCw className={cn('h-3 w-3', loading && 'animate-spin')} />
                  Refresh
                </button>
              </div>
            </>
          )}

          {!data && !loading && !cacheLoading && !error && (
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>No insight generated yet.</span>
              <button
                type="button"
                onClick={() => void generate()}
                className="font-semibold text-primary hover:underline"
              >
                Generate
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
