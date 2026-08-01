'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, Pencil, Play, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import {
  createScan,
  deleteRepository,
  listRepositoryBranches,
  type RemoteBranch,
} from '@/lib/api-client';

export function RepositoryActions({
  repositoryId,
  defaultBranch,
}: {
  repositoryId: string;
  defaultBranch: string;
}) {
  const router = useRouter();
  const [branch, setBranch] = useState(defaultBranch);
  const [branches, setBranches] = useState<RemoteBranch[] | null>(null);
  const [branchesLoading, setBranchesLoading] = useState(true);
  const [branchesError, setBranchesError] = useState<string | null>(null);
  // Manual fallback: typed-text input instead of dropdown. Used when the live
  // fetch fails OR the user needs to scan an arbitrary ref the list doesn't
  // surface (a tag, a stale PR branch, an exact commit SHA).
  const [manualBranch, setManualBranch] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function loadBranches(initial = false) {
    setBranchesLoading(true);
    setBranchesError(null);
    try {
      const data = await listRepositoryBranches(repositoryId);
      setBranches(data.items);
      if (!initial) {
        toast({
          tone: 'success',
          title: 'Branches refreshed',
          description: `${data.items.length} branch${data.items.length === 1 ? '' : 'es'} from origin.`,
        });
      }
      // If the stored default branch doesn't exist on origin anymore, fall
      // back to the first branch returned. Never silently lose the user's
      // current selection if it still exists.
      if (initial) {
        const exists = data.items.some((b) => b.name === branch);
        if (!exists && data.items[0]) setBranch(data.items[0].name);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to fetch branches.';
      setBranchesError(message);
      setBranches([]);
      // Auto-fall back to manual input so the user is never blocked.
      setManualBranch(true);
      if (!initial) {
        toast({ tone: 'error', title: 'Failed to fetch branches', description: message });
      }
    } finally {
      setBranchesLoading(false);
    }
  }

  useEffect(() => {
    void loadBranches(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repositoryId]);

  async function onScan() {
    setScanBusy(true);
    try {
      const scan = await createScan({
        repositoryId,
        branch: branch.trim() || undefined,
      });
      toast({
        tone: 'success',
        title: 'Scan queued',
        description: `Branch ${scan.branch}. Inspecting every attached database.`,
      });
      router.push(`/scans/${scan.id}`);
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Failed to start scan',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
      setScanBusy(false);
    }
  }

  async function onDelete() {
    setDeleting(true);
    try {
      await deleteRepository(repositoryId);
      toast({ tone: 'success', title: 'Repository removed' });
      router.push('/repositories');
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Delete failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
      setDeleting(false);
      setConfirmDelete(false);
    }
  }

  const showDropdown = !manualBranch && (branchesLoading || (branches && branches.length > 0));

  return (
    <>
      <div className="flex flex-col items-end gap-2">
        <div className="flex items-center gap-2">
          {showDropdown ? (
            <select
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              disabled={branchesLoading || scanBusy}
              className={cn(
                'h-10 max-w-[14rem] truncate rounded-lg border border-border bg-card px-3 text-sm transition-colors focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15',
                branchesLoading && 'cursor-progress opacity-70',
              )}
              title="Branch to scan"
            >
              {branchesLoading && <option value={branch}>Loading branches…</option>}
              {!branchesLoading &&
                branches &&
                branches.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name}
                  </option>
                ))}
            </select>
          ) : (
            <Input
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              placeholder="Branch"
              className="w-40"
              disabled={scanBusy}
            />
          )}

          <button
            type="button"
            onClick={() => void loadBranches(false)}
            disabled={branchesLoading || scanBusy}
            className="icon-button"
            title="Refresh branches from origin"
            aria-label="Refresh branches"
          >
            {branchesLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setManualBranch((v) => !v)}
            className="icon-button"
            title={manualBranch ? 'Switch back to dropdown' : 'Enter branch / ref manually'}
            aria-label="Toggle manual branch entry"
            disabled={scanBusy}
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>

          <Button onClick={onScan} disabled={scanBusy || !branch.trim()}>
            <Play className="mr-1 h-4 w-4" /> {scanBusy ? 'Starting…' : 'Run scan'}
          </Button>
          <Button
            variant="outline"
            onClick={() => setConfirmDelete(true)}
            disabled={scanBusy || deleting}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
        {branchesError && !branchesLoading && (
          <div className="max-w-md text-right text-[11px] text-destructive">
            Couldn&apos;t list branches from origin — {branchesError}. Type a branch name manually
            to scan anyway.
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={(o) => !deleting && setConfirmDelete(o)}
        destructive
        busy={deleting}
        title="Remove this repository?"
        description={
          <span>
            Deletes the repository from Scandrix along with its stored PAT credential and any cloned
            workspace files. Scan history, drift / query / optimization reports, and assessments
            tied to this repo are also removed. Attached databases (in the global registry) stay.
            This cannot be undone.
          </span>
        }
        confirmLabel="Remove repository"
        onConfirm={onDelete}
      />
    </>
  );
}
