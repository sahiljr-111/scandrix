'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, GitBranch, KeyRound } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PageHeader } from '@/components/ui/page-header';
import { toast } from '@/components/ui/toast';
import { onboardRepository } from '@/lib/api-client';

export default function OnboardRepositoryPage() {
  const router = useRouter();
  const [url, setUrl] = useState('');
  const [defaultBranch, setDefaultBranch] = useState('main');
  const [description, setDescription] = useState('');
  const [patToken, setPatToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const repo = await onboardRepository({
        url: url.trim(),
        defaultBranch: defaultBranch.trim() || undefined,
        description: description.trim() || undefined,
        patToken: patToken.trim(),
      });
      toast({
        tone: 'success',
        title: 'Repository onboarded',
        description: `${repo.fullName} is ready. Attach databases and run a scan to get started.`,
      });
      router.push(`/repositories/${repo.id}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Onboarding failed.';
      setError(message);
      toast({ tone: 'error', title: 'Onboarding failed', description: message });
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader
        breadcrumbs={[{ label: 'Repositories', href: '/repositories' }, { label: 'Onboard' }]}
        title="Onboard repository"
        description="Connect a GitHub repository to Scandrix for scanning."
      />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <GitBranch className="h-4 w-4" />
            Repository details
          </CardTitle>
          <CardDescription>
            Phase 1 uses a Personal Access Token. The token is encrypted at rest and never returned
            by the API.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={onSubmit} className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor="url">
                Repository URL or owner/name <span className="text-destructive">*</span>
              </Label>
              <Input
                id="url"
                placeholder="https://github.com/cars24/orders-service"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                required
                autoFocus
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="branch">Default branch</Label>
                <Input
                  id="branch"
                  placeholder="main"
                  value={defaultBranch}
                  onChange={(e) => setDefaultBranch(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="description">Description</Label>
                <Input
                  id="description"
                  placeholder="Optional notes for your team"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="pat" className="flex items-center gap-1.5">
                <KeyRound className="h-3.5 w-3.5" />
                GitHub Personal Access Token <span className="text-destructive">*</span>
              </Label>
              <Input
                id="pat"
                type="password"
                placeholder="ghp_xxx..."
                value={patToken}
                onChange={(e) => setPatToken(e.target.value)}
                required
                autoComplete="off"
              />
              <p className="text-xs text-muted-foreground">
                Requires <code className="rounded bg-muted px-1 py-0.5">repo</code> scope.
                Encrypted with AES-256-GCM before storage.
              </p>
            </div>

            {error && (
              <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex gap-2 pt-2">
              <Button type="submit" variant="gradient" disabled={submitting}>
                {submitting ? 'Onboarding…' : 'Onboard repository'}
              </Button>
              <Button type="button" variant="outline" onClick={() => router.back()}>
                Cancel
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
