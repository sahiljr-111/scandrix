'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, Plus, UserCircle2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/toast';
import { assignUserToRepo, unassignRepo, type ManagedUser } from '@/lib/api-client';

interface AssignedUser {
  id: string;
  email: string;
  displayName: string | null;
}

/**
 * Multi-assignee editor (Phase 4). DEVOPS-only. Renders one chip per
 * currently-assigned user with a remove button, plus a dropdown to add
 * another candidate. DEVOPS users are excluded from the candidate list —
 * they already see every repo, so assigning them is a no-op signal.
 *
 * The single-owner UI from Phase 2 lived in this same card; the change is
 * cosmetic + plural: same buttons, just N at a time.
 */
export function RepoAssignmentCard({
  repoFullName,
  assignedUsers,
  candidates,
}: {
  repoFullName: string;
  assignedUsers: AssignedUser[];
  candidates: Array<Pick<ManagedUser, 'id' | 'email' | 'displayName'>>;
}) {
  const router = useRouter();
  const [pickedUserId, setPickedUserId] = useState('');
  const [busy, setBusy] = useState(false);

  const availableCandidates = candidates.filter(
    (c) => !assignedUsers.some((a) => a.id === c.id),
  );

  async function onAssign() {
    if (!pickedUserId) return;
    setBusy(true);
    try {
      await assignUserToRepo(pickedUserId, repoFullName);
      toast({ tone: 'success', title: 'Assigned' });
      setPickedUserId('');
      router.refresh();
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Assign failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function onUnassign(user: AssignedUser) {
    setBusy(true);
    try {
      await unassignRepo(user.id, repoFullName);
      toast({
        tone: 'success',
        title: 'Removed',
        description: `${user.email} no longer has access.`,
      });
      router.refresh();
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Remove failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <UserCircle2 className="h-4 w-4" /> Assigned developers
        </CardTitle>
        <CardDescription>
          NORMAL users who can see, scan, and submit queries against this repository.
          DEVOPS see all repositories regardless of assignment.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-sm min-h-[3rem]">
          {assignedUsers.length === 0 ? (
            <span className="text-muted-foreground italic">
              No assigned developers — only DEVOPS can see this repository.
            </span>
          ) : (
            assignedUsers.map((u) => (
              <span
                key={u.id}
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-xs"
              >
                <span className="font-medium">{u.displayName ?? u.email}</span>
                {u.displayName && (
                  <span className="text-[10px] text-muted-foreground">({u.email})</span>
                )}
                <button
                  type="button"
                  onClick={() => onUnassign(u)}
                  disabled={busy}
                  className="rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:cursor-not-allowed disabled:opacity-50"
                  title={`Remove ${u.email}`}
                  aria-label={`Remove ${u.email}`}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="assignee">Add another developer</Label>
          <div className="flex items-center gap-2">
            <select
              id="assignee"
              value={pickedUserId}
              onChange={(e) => setPickedUserId(e.target.value)}
              className="h-9 flex-1 rounded-lg border border-border bg-card px-2 text-sm transition-colors focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15"
              disabled={busy || availableCandidates.length === 0}
            >
              <option value="">
                {availableCandidates.length === 0
                  ? assignedUsers.length === 0
                    ? 'No eligible users — create one first'
                    : 'All eligible developers already assigned'
                  : 'Pick a developer…'}
              </option>
              {availableCandidates.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.displayName ? `${u.displayName} (${u.email})` : u.email}
                </option>
              ))}
            </select>
            <Button size="sm" onClick={onAssign} disabled={busy || !pickedUserId}>
              {busy ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Plus className="h-3 w-3" />
              )}
              Add
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
