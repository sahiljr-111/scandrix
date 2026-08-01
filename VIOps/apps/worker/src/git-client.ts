import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import simpleGit from 'simple-git';
import { decrypt, loadKeyFromBase64 } from '@scandrix/crypto';
import type { PrismaClient } from '@scandrix/db';
import { loadConfig } from '@scandrix/config';

const config = loadConfig();
const encryptionKey = loadKeyFromBase64(config.CREDENTIAL_ENCRYPTION_KEY);
const workspaceRoot = path.resolve(config.SCANDRIX_WORKSPACE_DIR);

export interface CloneArgs {
  prisma: PrismaClient;
  repoFullName: string;
  cloneUrl: string;
  branch: string;
  credentialRef: string;
  workspaceKey: string;
}

export interface CloneOutcome {
  workspacePath: string;
  commitSha: string;
}

/**
 * Performs the actual `git clone`/`git fetch` against an authenticated HTTPS URL.
 * Mirrors apps/api/src/modules/github/github.service.ts on purpose — the worker
 * is intentionally decoupled from the API process so it can run on different
 * hosts. Both call paths converge on the same on-disk layout.
 */
export async function cloneOrUpdate(args: CloneArgs): Promise<CloneOutcome> {
  await mkdir(workspaceRoot, { recursive: true });
  const targetDir = path.join(workspaceRoot, args.workspaceKey);

  const token = await revealCredential(args.prisma, args.credentialRef);
  const authedUrl = embedToken(args.cloneUrl, token);

  const alreadyCloned = await isDirectory(path.join(targetDir, '.git'));

  if (!alreadyCloned) {
    await mkdir(targetDir, { recursive: true });
    const git = simpleGit(targetDir);
    await git.clone(authedUrl, targetDir, [
      '--branch',
      args.branch,
      '--single-branch',
      '--depth',
      '1',
    ]);
    await git.remote(['set-url', 'origin', args.cloneUrl]);
    const sha = (await git.revparse(['HEAD'])).trim();
    return { workspacePath: targetDir, commitSha: sha };
  }

  const git = simpleGit(targetDir);
  await git.remote(['set-url', 'origin', authedUrl]);
  try {
    // The initial clone used `--single-branch`, which pins .git/config's
    // fetch refspec to ONE branch — a plain `git fetch origin <other-branch>`
    // would land it in FETCH_HEAD without creating `refs/remotes/origin/<other-branch>`,
    // so the subsequent `git checkout <other-branch>` blows up with
    // "pathspec '<branch>' did not match any file(s) known to git" (the bug
    // the user hit right after the branch-dropdown feature shipped).
    //
    // Passing an explicit `<branch>:refs/remotes/origin/<branch>` refspec
    // forces the remote-tracking ref every time, bypassing the single-branch
    // config. `checkout -B` then creates-or-resets the local branch to that
    // ref atomically — works whether or not the local branch existed before,
    // and replaces the old checkout + reset --hard pair.
    await git.fetch([
      '--depth',
      '1',
      'origin',
      `${args.branch}:refs/remotes/origin/${args.branch}`,
    ]);
    await git.checkout(['-B', args.branch, `origin/${args.branch}`]);
  } finally {
    await git.remote(['set-url', 'origin', args.cloneUrl]);
  }

  const sha = (await git.revparse(['HEAD'])).trim();
  return { workspacePath: targetDir, commitSha: sha };
}

async function revealCredential(prisma: PrismaClient, label: string): Promise<string> {
  const row = await prisma.encryptedCredential.findUnique({ where: { label } });
  if (!row) {
    throw new Error(`Credential not found: ${label}`);
  }
  return decrypt(
    {
      ciphertext: Buffer.from(row.ciphertext),
      iv: Buffer.from(row.iv),
      authTag: Buffer.from(row.authTag),
    },
    encryptionKey,
  );
}

function embedToken(cloneUrl: string, token: string): string {
  const url = new URL(cloneUrl);
  url.username = encodeURIComponent('x-access-token');
  url.password = encodeURIComponent(token);
  return url.toString();
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    const s = await stat(p);
    return s.isDirectory();
  } catch {
    return false;
  }
}
