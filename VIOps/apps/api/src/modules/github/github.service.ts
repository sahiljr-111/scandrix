import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import simpleGit, { type SimpleGit } from 'simple-git';
import { loadConfig } from '@scandrix/config';
import type { GitHubAuthProviderKind } from '@scandrix/shared-types';
import { GitHubAuthFactory } from './github-auth.factory';

export interface ParsedGitHubUrl {
  owner: string;
  name: string;
  fullName: string;
  cloneUrl: string;
}

export interface CloneRequest {
  fullName: string;
  cloneUrl: string;
  branch: string;
  authProviderKind: GitHubAuthProviderKind;
  credentialRef: string;
  /** Sub-directory under the workspace root to clone into. */
  workspaceKey: string;
}

export interface CloneResult {
  workspacePath: string;
  commitSha: string;
  branch: string;
}

@Injectable()
export class GitHubService {
  private readonly logger = new Logger(GitHubService.name);
  private readonly workspaceRoot: string;

  constructor(private readonly authFactory: GitHubAuthFactory) {
    const config = loadConfig();
    this.workspaceRoot = path.resolve(config.SCANDRIX_WORKSPACE_DIR);
  }

  /**
   * Parses a GitHub URL or `owner/name` shorthand into its components.
   * Accepts: https://github.com/owner/name, git@github.com:owner/name.git, owner/name
   */
  parseRepositoryUrl(input: string): ParsedGitHubUrl {
    const trimmed = input.trim().replace(/\.git$/, '');

    // owner/name shorthand
    const shortMatch = /^([\w.-]+)\/([\w.-]+)$/.exec(trimmed);
    if (shortMatch) {
      const [, owner, name] = shortMatch as unknown as [string, string, string];
      return {
        owner,
        name,
        fullName: `${owner}/${name}`,
        cloneUrl: `https://github.com/${owner}/${name}.git`,
      };
    }

    // HTTPS URL
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const url = new URL(trimmed);
      const [, owner, name] = url.pathname.split('/');
      if (!owner || !name) throw new Error(`Could not parse owner/name from URL: ${input}`);
      return {
        owner,
        name,
        fullName: `${owner}/${name}`,
        cloneUrl: `https://github.com/${owner}/${name}.git`,
      };
    }

    // SSH URL: git@github.com:owner/name
    const sshMatch = /^git@[\w.-]+:([\w.-]+)\/([\w.-]+)$/.exec(trimmed);
    if (sshMatch) {
      const [, owner, name] = sshMatch as unknown as [string, string, string];
      return {
        owner,
        name,
        fullName: `${owner}/${name}`,
        cloneUrl: `https://github.com/${owner}/${name}.git`,
      };
    }

    throw new Error(`Unrecognized repository URL or shorthand: ${input}`);
  }

  /**
   * Clones (or fast-forwards) a repository into the workspace and returns the
   * resulting path + head commit. Existing clones are reused with `git fetch
   * + reset --hard` to avoid re-downloading on every scan.
   */
  async cloneOrUpdate(req: CloneRequest): Promise<CloneResult> {
    const targetDir = path.join(this.workspaceRoot, req.workspaceKey);
    await mkdir(this.workspaceRoot, { recursive: true });

    const auth = this.authFactory.forKind(req.authProviderKind);
    const authenticatedUrl = await auth.buildAuthenticatedCloneUrl({
      cloneUrl: req.cloneUrl,
      credentialRef: req.credentialRef,
    });

    let git: SimpleGit;
    const alreadyCloned = await directoryExists(path.join(targetDir, '.git'));

    if (!alreadyCloned) {
      this.logger.log(`Cloning ${req.fullName} (${req.branch}) into ${targetDir}`);
      await mkdir(targetDir, { recursive: true });
      git = simpleGit(targetDir);
      await git.clone(authenticatedUrl, targetDir, [
        '--branch',
        req.branch,
        '--single-branch',
        '--depth',
        '1',
      ]);
      // Rewrite the remote URL so the token is not persisted in `.git/config`.
      await git.remote(['set-url', 'origin', req.cloneUrl]);
    } else {
      this.logger.log(`Updating ${req.fullName} (${req.branch}) in ${targetDir}`);
      git = simpleGit(targetDir);
      // Temporarily set authenticated remote, fetch, then restore.
      await git.remote(['set-url', 'origin', authenticatedUrl]);
      try {
        // The initial clone used `--single-branch`, which pins .git/config's
        // refspec to ONE branch — a plain `git fetch origin <other-branch>`
        // would land it in FETCH_HEAD without creating `origin/<other-branch>`,
        // so the subsequent checkout fails with "pathspec did not match any
        // file(s) known to git". Passing an explicit `<branch>:refs/remotes/origin/<branch>`
        // refspec sidesteps that config and force-creates the remote-tracking
        // ref every time. `checkout -B` then creates-or-resets the local
        // branch to that ref in one step (safer than separate checkout+reset
        // when switching branches across scans).
        await git.fetch([
          '--depth',
          '1',
          'origin',
          `${req.branch}:refs/remotes/origin/${req.branch}`,
        ]);
        await git.checkout(['-B', req.branch, `origin/${req.branch}`]);
      } finally {
        await git.remote(['set-url', 'origin', req.cloneUrl]);
      }
    }

    const sha = (await git.revparse(['HEAD'])).trim();
    return { workspacePath: targetDir, commitSha: sha, branch: req.branch };
  }

  /**
   * Lists the heads of a remote repository (one entry per branch). Uses
   * `git ls-remote --heads` — a single authenticated HTTPS round-trip with
   * no clone, no working tree. Output looks like:
   *
   *   <sha>\trefs/heads/<branch-name>
   *
   * We strip the `refs/heads/` prefix so callers get clean branch names.
   * No persistence: branches drift fast; the dropdown re-fetches on demand.
   */
  async listRemoteBranches(req: {
    cloneUrl: string;
    authProviderKind: GitHubAuthProviderKind;
    credentialRef: string;
  }): Promise<Array<{ name: string; sha: string }>> {
    const auth = this.authFactory.forKind(req.authProviderKind);
    const authenticatedUrl = await auth.buildAuthenticatedCloneUrl({
      cloneUrl: req.cloneUrl,
      credentialRef: req.credentialRef,
    });

    // simple-git's listRemote returns the raw newline-delimited output. We
    // parse it ourselves so we don't depend on undocumented array shape.
    let raw: string;
    try {
      raw = await simpleGit().listRemote(['--heads', authenticatedUrl]);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'git ls-remote failed';
      // Surface a clean error for the API layer; never leak the authed URL.
      throw new Error(
        `Failed to list branches for ${req.cloneUrl}. Check that the PAT is still valid and the repo exists. (${message.replace(authenticatedUrl, req.cloneUrl)})`,
      );
    }

    const branches: Array<{ name: string; sha: string }> = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const [sha, ref] = trimmed.split(/\s+/, 2);
      if (!sha || !ref || !ref.startsWith('refs/heads/')) continue;
      branches.push({ name: ref.slice('refs/heads/'.length), sha });
    }
    return branches.sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Best-effort cleanup. Used when offboarding a repository.
   */
  async removeWorkspace(workspaceKey: string): Promise<void> {
    const target = path.join(this.workspaceRoot, workspaceKey);
    await rm(target, { recursive: true, force: true });
  }
}

async function directoryExists(p: string): Promise<boolean> {
  try {
    const { stat } = await import('node:fs/promises');
    const s = await stat(p);
    return s.isDirectory();
  } catch {
    return false;
  }
}
