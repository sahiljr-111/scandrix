import { Injectable, NotImplementedException } from '@nestjs/common';
import type { GitHubAuthProvider } from './github-auth.interface';

/**
 * Placeholder for GitHub App installation-token flow.
 *
 * Wire-up plan (later phase):
 *   1. Read App ID + PEM private key from CredentialStore (label: "github-app:<id>").
 *   2. Sign a JWT (RS256, 10-minute exp, iss=appId).
 *   3. Exchange JWT for an installation token via
 *      POST /app/installations/{installation_id}/access_tokens.
 *   4. Cache the installation token in-memory until ~5 min before expiry.
 *
 * Wired into the module today as a non-functional binding so callers can
 * select it via authProviderKind without runtime errors that look like bugs.
 */
@Injectable()
export class GitHubAppAuthProvider implements GitHubAuthProvider {
  readonly kind = 'GITHUB_APP' as const;

  async buildAuthenticatedCloneUrl(): Promise<string> {
    throw new NotImplementedException(
      'GitHub App auth is not enabled in Phase 1. Onboard the repo with authProviderKind=PAT.',
    );
  }

  async getApiToken(): Promise<string> {
    throw new NotImplementedException(
      'GitHub App auth is not enabled in Phase 1. Onboard the repo with authProviderKind=PAT.',
    );
  }
}
