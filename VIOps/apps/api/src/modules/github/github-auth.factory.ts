import { Injectable } from '@nestjs/common';
import type { GitHubAuthProviderKind } from '@scandrix/shared-types';
import type { GitHubAuthProvider } from './github-auth.interface';
import { PatGitHubAuthProvider } from './pat-auth.provider';
import { GitHubAppAuthProvider } from './github-app-auth.provider';

/**
 * Resolves the right auth provider for a given repository at call-time.
 * Repositories store `authProviderKind` so downstream services don't need to
 * know how a credential is implemented — only which provider to ask.
 */
@Injectable()
export class GitHubAuthFactory {
  constructor(
    private readonly pat: PatGitHubAuthProvider,
    private readonly app: GitHubAppAuthProvider,
  ) {}

  forKind(kind: GitHubAuthProviderKind): GitHubAuthProvider {
    switch (kind) {
      case 'PAT':
        return this.pat;
      case 'GITHUB_APP':
        return this.app;
    }
  }
}
