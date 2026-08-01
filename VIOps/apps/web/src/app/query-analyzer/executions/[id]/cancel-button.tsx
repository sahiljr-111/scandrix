'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';
import { cancelQueryExecution } from '@/lib/api-client';

export function CancelButton({ executionId }: { executionId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onConfirm() {
    setBusy(true);
    try {
      await cancelQueryExecution(executionId);
      toast({ tone: 'success', title: 'Execution cancelled' });
      router.refresh();
      setOpen(false);
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Cancel failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)} disabled={busy}>
        <X className="mr-1 h-3 w-3" /> Cancel
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={(o) => !busy && setOpen(o)}
        destructive
        busy={busy}
        title="Cancel this execution?"
        description="The scheduled query will not run. Already-running executions cannot be cancelled."
        confirmLabel="Cancel execution"
        cancelLabel="Keep it"
        onConfirm={onConfirm}
      />
    </>
  );
}
