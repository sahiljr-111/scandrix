/**
 * GitHubAuthProvider abstracts how we obtain credentials needed to clone /
 * fetch from a repository. Implementations decide whether that means
 * resolving a stored PAT, exchanging a GitHub App installation for a short-
 * lived token, or something else.
 *
 * Phase 1 implements PAT only. The interface exists so swapping in GitHub
 * App auth is a single-class change with no churn to callers.
 */
export interface GitHubAuthProvider {
  readonly kind: 'PAT' | 'GITHUB_APP';

  /**
   * Returns an HTTPS clone URL with credentials embedded, suitable for use
   * with `git clone` over HTTPS. Callers must NOT log this string and should
   * discard it immediately after handing it to git.
   */
  buildAuthenticatedCloneUrl(opts: { cloneUrl: string; credentialRef: string }): Promise<string>;

  /**
   * Returns a short-lived bearer token usable against the GitHub REST/GraphQL APIs.
   * For PAT this is the same token across calls; for GitHub App this rotates.
   */
  getApiToken(opts: { credentialRef: string }): Promise<string>;
}

export const GITHUB_AUTH_PAT = Symbol('GITHUB_AUTH_PAT');
export const GITHUB_AUTH_APP = Symbol('GITHUB_AUTH_APP');
