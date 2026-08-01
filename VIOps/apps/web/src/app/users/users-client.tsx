'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Check,
  KeyRound,
  Loader2,
  Plus,
  ShieldOff,
  UserMinus,
  UserPlus,
  X,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import {
  assignUserToRepo,
  changeUserRole,
  createUser,
  deactivateUser,
  resetUserPassword,
  resetUserTotp,
  unassignRepo,
  updateUser,
  type ManagedUser,
  type UserRole,
} from '@/lib/api-client';

interface RepoOption {
  id: string;
  fullName: string;
}

/**
 * One-page surface for everything an admin can do to a user account. We keep
 * row-level actions in inline drawers (no separate detail page) so the
 * common cases — promote, assign, reset — are one click away.
 */
export function UsersClient({
  initialUsers,
  repos,
  currentUserId,
}: {
  initialUsers: ManagedUser[];
  repos: RepoOption[];
  currentUserId: string;
}) {
  const [users, setUsers] = useState(initialUsers);
  const [openId, setOpenId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button variant="gradient" size="sm" onClick={() => setCreateOpen(true)}>
          <Plus className="h-3.5 w-3.5" /> New user
        </Button>
      </div>

      <Card className="overflow-hidden">
        <div className="divide-y divide-border">
          {users.map((u) => (
            <UserRow
              key={u.id}
              user={u}
              isSelf={u.id === currentUserId}
              repos={repos}
              expanded={openId === u.id}
              onToggle={() => setOpenId(openId === u.id ? null : u.id)}
              onChange={(next) =>
                setUsers((prev) => prev.map((p) => (p.id === next.id ? next : p)))
              }
            />
          ))}
        </div>
      </Card>

      {createOpen && (
        <CreateUserModal
          onClose={() => setCreateOpen(false)}
          onCreated={(u) => {
            setUsers((prev) => [...prev, u]);
            setCreateOpen(false);
          }}
        />
      )}
    </div>
  );
}

function UserRow({
  user,
  isSelf,
  repos,
  expanded,
  onToggle,
  onChange,
}: {
  user: ManagedUser;
  isSelf: boolean;
  repos: RepoOption[];
  expanded: boolean;
  onToggle: () => void;
  onChange: (next: ManagedUser) => void;
}) {
  return (
    <div>
      <button
        type="button"
        onClick={onToggle}
        className={cn(
          'flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-accent/30',
          expanded && 'bg-accent/20',
        )}
      >
        <div className="flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">
              {user.displayName ?? user.email}
            </span>
            {user.displayName && (
              <span className="text-[11px] text-muted-foreground">{user.email}</span>
            )}
            {isSelf && <Badge variant="outline" className="text-[10px]">you</Badge>}
            <Badge
              className={cn(
                'text-[10px]',
                user.role === 'DEVOPS'
                  ? 'bg-blue-500/15 text-blue-600 dark:text-blue-400'
                  : 'bg-muted text-muted-foreground',
              )}
            >
              {user.role}
            </Badge>
            {!user.isActive && (
              <Badge className="bg-orange-500/15 text-orange-700 text-[10px] dark:text-orange-500">
                inactive
              </Badge>
            )}
            {user.totpEnabled ? (
              <Badge className="bg-emerald-500/15 text-emerald-700 text-[10px] dark:text-emerald-400">
                2FA on
              </Badge>
            ) : (
              <Badge variant="outline" className="text-[10px]">
                2FA off
              </Badge>
            )}
          </div>
          <div className="text-[11px] text-muted-foreground">
            {user.assignedRepositories.length === 0
              ? 'No repos'
              : `${user.assignedRepositories.length} repo${user.assignedRepositories.length === 1 ? '' : 's'}: ${user.assignedRepositories.map((r) => r.fullName).join(', ')}`}
          </div>
        </div>
        <span className="text-xs text-muted-foreground">
          {expanded ? 'Hide' : 'Manage'}
        </span>
      </button>

      {expanded && (
        <UserDrawer
          user={user}
          isSelf={isSelf}
          repos={repos}
          onChange={onChange}
        />
      )}
    </div>
  );
}

function UserDrawer({
  user,
  isSelf,
  repos,
  onChange,
}: {
  user: ManagedUser;
  isSelf: boolean;
  repos: RepoOption[];
  onChange: (next: ManagedUser) => void;
}) {
  const router = useRouter();
  const [displayName, setDisplayName] = useState(user.displayName ?? '');
  const [password, setPassword] = useState('');
  const [repoToAssign, setRepoToAssign] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [confirmRole, setConfirmRole] = useState(false);
  const [confirmDeactivate, setConfirmDeactivate] = useState(false);
  const [confirmTotpReset, setConfirmTotpReset] = useState(false);
  const [busy, setBusy] = useState(false);

  const targetRole: UserRole = user.role === 'DEVOPS' ? 'NORMAL' : 'DEVOPS';
  const availableRepos = repos.filter(
    (r) => !user.assignedRepositories.some((a) => a.id === r.id),
  );

  async function onSaveProfile() {
    setSavingProfile(true);
    try {
      const next = await updateUser(user.id, { displayName: displayName.trim() });
      onChange(next);
      toast({ tone: 'success', title: 'Saved', description: 'Display name updated.' });
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Save failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
    } finally {
      setSavingProfile(false);
    }
  }

  async function onResetPassword() {
    if (password.length < 8) return;
    setBusy(true);
    try {
      await resetUserPassword(user.id, password);
      setPassword('');
      toast({
        tone: 'success',
        title: 'Password reset',
        description: 'The user will need the new password on next login.',
      });
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Reset failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function onChangeRole() {
    setBusy(true);
    try {
      const next = await changeUserRole(user.id, targetRole);
      onChange(next);
      setConfirmRole(false);
      toast({
        tone: 'success',
        title: `Role changed`,
        description: `${next.email} is now ${next.role}.`,
      });
      router.refresh();
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Role change failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function onDeactivate() {
    setBusy(true);
    try {
      const next = await deactivateUser(user.id);
      onChange(next);
      setConfirmDeactivate(false);
      toast({ tone: 'success', title: 'User deactivated' });
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Deactivate failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function onReactivate() {
    setBusy(true);
    try {
      const next = await updateUser(user.id, { isActive: true });
      onChange(next);
      toast({ tone: 'success', title: 'User reactivated' });
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Reactivate failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function onTotpReset() {
    setBusy(true);
    try {
      await resetUserTotp(user.id);
      onChange({ ...user, totpEnabled: false });
      setConfirmTotpReset(false);
      toast({
        tone: 'success',
        title: 'TOTP reset',
        description: `${user.email} will re-enroll on next login.`,
      });
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Reset failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function onAssign() {
    if (!repoToAssign) return;
    setBusy(true);
    try {
      const next = await assignUserToRepo(user.id, repoToAssign);
      onChange(next);
      setRepoToAssign('');
      toast({ tone: 'success', title: 'Repo assigned' });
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

  async function onUnassign(repoFullName: string) {
    setBusy(true);
    try {
      // Phase 4 multi-assign: the unassign call now takes both (userId, repoRef)
      // so we remove ONLY this user from the repo, not every assignee.
      await unassignRepo(user.id, repoFullName);
      onChange({
        ...user,
        assignedRepositories: user.assignedRepositories.filter(
          (r) => r.fullName !== repoFullName,
        ),
      });
      toast({ tone: 'success', title: 'Unassigned' });
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Unassign failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="border-t border-border bg-muted/20 px-4 py-4">
      <div className="grid gap-4 md:grid-cols-2">
        <section className="space-y-2">
          <Label className="text-[11px] uppercase tracking-wider text-muted-foreground">
            Profile
          </Label>
          <Input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Display name"
            disabled={savingProfile}
          />
          <Button size="sm" onClick={onSaveProfile} disabled={savingProfile}>
            {savingProfile ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
            Save
          </Button>
        </section>

        <section className="space-y-2">
          <Label className="text-[11px] uppercase tracking-wider text-muted-foreground">
            Password
          </Label>
          <Input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="New password (8+ chars)"
            disabled={busy}
          />
          <Button
            size="sm"
            variant="outline"
            onClick={onResetPassword}
            disabled={busy || password.length < 8}
          >
            <KeyRound className="h-3 w-3" /> Reset password
          </Button>
        </section>

        <section className="space-y-2">
          <Label className="text-[11px] uppercase tracking-wider text-muted-foreground">
            Role
          </Label>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setConfirmRole(true)}
              disabled={busy || isSelf}
              title={isSelf ? 'You cannot change your own role.' : undefined}
            >
              {user.role === 'DEVOPS' ? <UserMinus className="h-3 w-3" /> : <UserPlus className="h-3 w-3" />}
              {user.role === 'DEVOPS' ? 'Demote to NORMAL' : 'Promote to DEVOPS'}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setConfirmTotpReset(true)}
              disabled={busy || !user.totpEnabled}
            >
              <ShieldOff className="h-3 w-3" /> Reset 2FA
            </Button>
          </div>
        </section>

        <section className="space-y-2">
          <Label className="text-[11px] uppercase tracking-wider text-muted-foreground">
            Status
          </Label>
          {user.isActive ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setConfirmDeactivate(true)}
              disabled={busy || isSelf}
              title={isSelf ? 'You cannot deactivate yourself.' : undefined}
            >
              <X className="h-3 w-3" /> Deactivate
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={onReactivate} disabled={busy}>
              <Check className="h-3 w-3" /> Reactivate
            </Button>
          )}
        </section>

        <section className="space-y-2 md:col-span-2">
          <Label className="text-[11px] uppercase tracking-wider text-muted-foreground">
            Repositories
          </Label>
          <div className="flex flex-wrap gap-2">
            {user.assignedRepositories.length === 0 && (
              <span className="text-[11px] text-muted-foreground">No repos assigned.</span>
            )}
            {user.assignedRepositories.map((r) => (
              <span
                key={r.id}
                className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 text-[11px]"
              >
                {r.fullName}
                <button
                  type="button"
                  onClick={() => onUnassign(r.fullName)}
                  disabled={busy}
                  className="rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                  title="Unassign"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <select
              value={repoToAssign}
              onChange={(e) => setRepoToAssign(e.target.value)}
              className="h-9 flex-1 rounded-lg border border-border bg-card px-2 text-sm transition-colors focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15"
              disabled={busy || availableRepos.length === 0}
            >
              <option value="">
                {availableRepos.length === 0 ? 'All repos already assigned' : 'Pick a repo…'}
              </option>
              {availableRepos.map((r) => (
                <option key={r.id} value={r.fullName}>
                  {r.fullName}
                </option>
              ))}
            </select>
            <Button size="sm" onClick={onAssign} disabled={busy || !repoToAssign}>
              <Plus className="h-3 w-3" /> Assign
            </Button>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Single-owner per repo for v1 — assigning reassigns from the previous owner if any.
          </p>
        </section>
      </div>

      <ConfirmDialog
        open={confirmRole}
        onOpenChange={(o) => !busy && setConfirmRole(o)}
        busy={busy}
        title={user.role === 'DEVOPS' ? 'Demote to NORMAL?' : 'Promote to DEVOPS?'}
        description={
          user.role === 'DEVOPS'
            ? 'This user will lose access to approvals, databases, and admin actions.'
            : 'This user will gain access to all repos, databases, and approvals. They must enroll in TOTP on next login.'
        }
        confirmLabel={user.role === 'DEVOPS' ? 'Demote' : 'Promote'}
        onConfirm={onChangeRole}
      />
      <ConfirmDialog
        open={confirmDeactivate}
        onOpenChange={(o) => !busy && setConfirmDeactivate(o)}
        destructive
        busy={busy}
        title="Deactivate this user?"
        description="They will be unable to sign in. Audit history stays intact and you can reactivate later."
        confirmLabel="Deactivate"
        onConfirm={onDeactivate}
      />
      <ConfirmDialog
        open={confirmTotpReset}
        onOpenChange={(o) => !busy && setConfirmTotpReset(o)}
        destructive
        busy={busy}
        title="Reset TOTP for this user?"
        description="Their authenticator app will stop working — they re-enroll on next login. Use this after a lost device."
        confirmLabel="Reset 2FA"
        onConfirm={onTotpReset}
      />
    </div>
  );
}

function CreateUserModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (u: ManagedUser) => void;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<UserRole>('NORMAL');
  const [busy, setBusy] = useState(false);

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const created = await createUser({
        email: email.trim(),
        password,
        displayName: displayName.trim() || undefined,
        role,
      });
      onCreated(created);
      toast({ tone: 'success', title: 'User created' });
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Create failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <Card className="w-full max-w-sm" onClick={(e) => e.stopPropagation()}>
        <CardContent className="space-y-4 p-5">
          <div>
            <h2 className="text-base font-semibold">New user</h2>
            <p className="text-xs text-muted-foreground">
              They&apos;ll receive no email — share the password securely after creating.
            </p>
          </div>
          <form onSubmit={onCreate} className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="ne">Email</Label>
              <Input
                id="ne"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                disabled={busy}
                autoFocus
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="nd">Display name (optional)</Label>
              <Input
                id="nd"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                disabled={busy}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="np">Password</Label>
              <Input
                id="np"
                type="text"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="8+ characters"
                required
                disabled={busy}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Role</Label>
              <div className="flex gap-2">
                {(['NORMAL', 'DEVOPS'] as const).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRole(r)}
                    disabled={busy}
                    className={cn(
                      'flex-1 rounded-lg border px-3 py-2 text-xs font-medium transition-colors',
                      role === r
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-border text-muted-foreground hover:border-border/80',
                    )}
                  >
                    {r}
                  </button>
                ))}
              </div>
              {role === 'DEVOPS' && (
                <p className="text-[11px] text-muted-foreground">
                  Will be required to enroll in TOTP on first sign-in.
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant="gradient"
                disabled={busy || email.length === 0 || password.length < 8}
              >
                {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
                Create user
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
