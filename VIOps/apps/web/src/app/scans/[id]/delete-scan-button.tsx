'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';
import { deleteScan } from '@/lib/api-client';

/**
 * "Delete scan" button for the scan-detail header. Removes the scan and all
 * its cascade-owned rows (services / models / logs / drift / query analysis /
 * optimization). DB snapshots survive (scanId set to NULL) so the live Query
 * Analyzer keeps working.
 */
export function DeleteScanButton({
  scanId,
  repositoryId,
}: {
  scanId: string;
  repositoryId: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onConfirm() {
    setBusy(true);
    try {
      await deleteScan(scanId);
      toast({ tone: 'success', title: 'Scan deleted' });
      // Send the user back to the repository page they came from.
      router.push(`/repositories/${repositoryId}`);
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Delete failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
      setBusy(false);
      setOpen(false);
    }
  }

  return (
    <>
      <Button
        variant="outline"
        onClick={() => setOpen(true)}
        disabled={busy}
        title="Delete this scan"
      >
        <Trash2 className="h-4 w-4" />
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={(o) => !busy && setOpen(o)}
        destructive
        busy={busy}
        title="Delete this scan?"
        description={
          <span>
            Removes the scan along with its detected services, parsed models, logs, drift /
            query / optimization findings. Inspected database snapshots are kept (they belong to
            the target DBs, not the scan). This cannot be undone.
          </span>
        }
        confirmLabel="Delete scan"
        onConfirm={onConfirm}
      />
    </>
  );
}
