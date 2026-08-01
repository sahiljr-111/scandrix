'use client';

import * as React from 'react';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface DataTableColumn<Row> {
  /** Stable id for the column. */
  id: string;
  /** Header label. Pass `null` for a column with no header label (e.g. an actions cell). */
  header: React.ReactNode;
  /** Width hint (Tailwind class), e.g. 'w-32'. */
  width?: string;
  /** Cell horizontal alignment. Default 'left'. */
  align?: 'left' | 'center' | 'right';
  /** Cell renderer. */
  cell: (row: Row) => React.ReactNode;
}

export interface DataTableFilter {
  id: string;
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (v: string) => void;
}

interface DataTableProps<Row> {
  rows: Row[];
  columns: DataTableColumn<Row>[];
  /** Extracts the field(s) to search against. */
  searchAccessor: (row: Row) => string;
  /** Optional secondary filters rendered as selects next to the search box. */
  filters?: DataTableFilter[];
  /** Page size. Default 10. */
  pageSize?: number;
  /** Optional row-click navigation. */
  onRowClick?: (row: Row) => void;
  /** Optional emptied-state element to render when there are no results. */
  emptyState?: React.ReactNode;
  /** Optional row id for React key. */
  rowKey?: (row: Row) => string;
  /** Placeholder for the search input. */
  searchPlaceholder?: string;
}

export function DataTable<Row>({
  rows,
  columns,
  searchAccessor,
  filters,
  pageSize = 10,
  onRowClick,
  emptyState,
  rowKey,
  searchPlaceholder = 'Search…',
}: DataTableProps<Row>) {
  const [q, setQ] = React.useState('');
  const [page, setPage] = React.useState(0);

  // Reset to first page when filters or query change.
  React.useEffect(() => {
    setPage(0);
  }, [q, ...(filters ?? []).map((f) => f.value)]);

  const filtered = React.useMemo(() => {
    const term = q.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((r) => searchAccessor(r).toLowerCase().includes(term));
  }, [rows, q, searchAccessor]);

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages - 1);
  const start = safePage * pageSize;
  const end = Math.min(start + pageSize, total);
  const pageRows = filtered.slice(start, end);

  return (
    <div className="space-y-3">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={searchPlaceholder}
            className="h-9 w-full rounded-lg border border-border bg-card pl-9 pr-3 text-sm placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15"
          />
        </div>
        {filters?.map((f) => (
          <select
            key={f.id}
            value={f.value}
            onChange={(e) => f.onChange(e.target.value)}
            className="h-9 rounded-lg border border-border bg-card px-3 text-sm transition-colors focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15"
            aria-label={f.label}
          >
            {f.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        ))}
        <div className="ml-auto text-xs text-muted-foreground">
          {total === 0
            ? '0 results'
            : `Showing ${start + 1}–${end} of ${total}${rows.length !== total ? ` (${rows.length} total)` : ''}`}
        </div>
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-xl border border-border/70 bg-card">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border/70 bg-muted/40">
                {columns.map((c) => (
                  <th
                    key={c.id}
                    className={cn(
                      'h-10 px-4 text-left text-[11px] font-semibold uppercase tracking-wider text-muted-foreground',
                      c.align === 'right' && 'text-right',
                      c.align === 'center' && 'text-center',
                      c.width,
                    )}
                  >
                    {c.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pageRows.length === 0 ? (
                <tr>
                  <td colSpan={columns.length} className="px-4 py-16 text-center">
                    {emptyState ?? (
                      <div className="text-sm text-muted-foreground">
                        No results match the current filters.
                      </div>
                    )}
                  </td>
                </tr>
              ) : (
                pageRows.map((row, idx) => (
                  <tr
                    key={rowKey ? rowKey(row) : idx}
                    onClick={() => onRowClick?.(row)}
                    className={cn(
                      'border-b border-border/40 transition-colors last:border-b-0',
                      onRowClick && 'cursor-pointer hover:bg-accent/40',
                    )}
                  >
                    {columns.map((c) => (
                      <td
                        key={c.id}
                        className={cn(
                          'px-4 py-3 align-middle',
                          c.align === 'right' && 'text-right',
                          c.align === 'center' && 'text-center',
                        )}
                      >
                        {c.cell(row)}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Pagination — always rendered for predictable layout. With a single page
          we still show the row counter and disabled prev/next so users know the
          table has pagination wired up. */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="text-xs text-muted-foreground">
          {total === 0 ? (
            'No results'
          ) : (
            <>
              Page <strong className="text-foreground">{safePage + 1}</strong> of{' '}
              <strong className="text-foreground">{totalPages}</strong>
              <span className="ml-2">
                · {start + 1}–{end} of {total}
              </span>
            </>
          )}
        </div>
        <div className="flex items-center gap-1">
          <PaginationButton
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            disabled={safePage === 0}
            aria-label="Previous page"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </PaginationButton>
          {buildPageList(safePage, totalPages).map((p, i) =>
            p === '…' ? (
              <span key={`gap-${i}`} className="px-1 text-xs text-muted-foreground">
                …
              </span>
            ) : (
              <PaginationButton
                key={p}
                onClick={() => setPage(p as number)}
                active={p === safePage}
              >
                {(p as number) + 1}
              </PaginationButton>
            ),
          )}
          <PaginationButton
            onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
            disabled={safePage >= totalPages - 1}
            aria-label="Next page"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </PaginationButton>
        </div>
      </div>
    </div>
  );
}

function PaginationButton({
  children,
  active,
  disabled,
  onClick,
  ...rest
}: {
  children: React.ReactNode;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
} & React.AriaAttributes) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'inline-flex h-8 min-w-[2rem] items-center justify-center rounded-md border px-2 text-xs font-medium transition-colors',
        active
          ? 'border-primary bg-primary text-primary-foreground shadow-sm'
          : 'border-border bg-card text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-card',
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

function buildPageList(current: number, total: number): Array<number | '…'> {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i);
  const pages: Array<number | '…'> = [0];
  const left = Math.max(1, current - 1);
  const right = Math.min(total - 2, current + 1);
  if (left > 1) pages.push('…');
  for (let i = left; i <= right; i++) pages.push(i);
  if (right < total - 2) pages.push('…');
  pages.push(total - 1);
  return pages;
}
