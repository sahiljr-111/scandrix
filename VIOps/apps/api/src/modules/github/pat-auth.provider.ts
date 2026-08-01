import { Injectable } from '@nestjs/common';
import { CredentialStoreService } from '../credentials/credential-store.service';
import type { GitHubAuthProvider } from './github-auth.interface';

@Injectable()
export class PatGitHubAuthProvider implements GitHubAuthProvider {
  readonly kind = 'PAT' as const;

  constructor(private readonly credentials: CredentialStoreService) {}

  async buildAuthenticatedCloneUrl(opts: {
    cloneUrl: string;
    credentialRef: string;
  }): Promise<string> {
    const token = await this.credentials.reveal(opts.credentialRef);
    const url = new URL(opts.cloneUrl);
    // GitHub accepts `https://<token>@github.com/owner/name.git`
    url.username = encodeURIComponent('x-access-token');
    url.password = encodeURIComponent(token);
    return url.toString();
  }

  async getApiToken(opts: { credentialRef: string }): Promise<string> {
    return this.credentials.reveal(opts.credentialRef);
  }
}
