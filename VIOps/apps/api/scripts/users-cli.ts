/**
 * Tiny CLI for Phase 2 user/role/assignment management. Intentionally not a
 * full admin UI — that's deferred to v1.1. For now, DEVOPS uses these from
 * the workspace root:
 *
 *   pnpm --filter @scandrix/api scandrix:users create <email> <password> [normal|devops] ["Display Name"]
 *   pnpm --filter @scandrix/api scandrix:users promote <email>
 *   pnpm --filter @scandrix/api scandrix:users demote  <email>
 *   pnpm --filter @scandrix/api scandrix:users assign  <email> <repo-id-or-fullName>
 *   pnpm --filter @scandrix/api scandrix:users unassign <email> <repo-id-or-fullName>
 *   pnpm --filter @scandrix/api scandrix:users reset-totp <email>
 *   pnpm --filter @scandrix/api scandrix:users list
 *
 * Argon2id is shared with the live login path (AuthService.hashPassword) so
 * passwords created here verify identically.
 */

import 'reflect-metadata';
import { loadConfig } from '@scandrix/config';
import { PrismaClient } from '@scandrix/db';
import { AuthService } from '../src/modules/auth/auth.service';

// Loads the workspace `.env` (walks up from cwd) so PrismaClient sees
// DATABASE_URL when invoked as a one-off CLI rather than via the API process.
loadConfig();

type Command =
  | { kind: 'create'; email: string; password: string; role: 'NORMAL' | 'DEVOPS'; displayName?: string }
  | { kind: 'promote' | 'demote'; email: string }
  | { kind: 'assign'; email: string; repoRef: string }
  | { kind: 'unassign'; email: string; repoRef: string }
  | { kind: 'reset-totp'; email: string }
  | { kind: 'executions'; email: string }
  | { kind: 'list' };

function parseArgs(argv: string[]): Command {
  const [verb, ...rest] = argv;
  switch (verb) {
    case 'create': {
      const [email, password, roleRaw = 'normal', displayName] = rest;
      if (!email || !password) {
        throw new Error('Usage: create <email> <password> [normal|devops] ["Display Name"]');
      }
      const role = roleRaw.toUpperCase() === 'DEVOPS' ? 'DEVOPS' : 'NORMAL';
      return { kind: 'create', email, password, role, displayName };
    }
    case 'promote':
    case 'demote': {
      const [email] = rest;
      if (!email) throw new Error(`Usage: ${verb} <email>`);
      return { kind: verb, email };
    }
    case 'assign': {
      const [email, repoRef] = rest;
      if (!email || !repoRef) throw new Error('Usage: assign <email> <repo-id-or-fullName>');
      return { kind: 'assign', email, repoRef };
    }
    case 'unassign': {
      const [email, repoRef] = rest;
      if (!email || !repoRef) {
        throw new Error('Usage: unassign <email> <repo-id-or-fullName>');
      }
      return { kind: 'unassign', email, repoRef };
    }
    case 'reset-totp': {
      const [email] = rest;
      if (!email) throw new Error('Usage: reset-totp <email>');
      return { kind: 'reset-totp', email };
    }
    case 'executions': {
      const [email] = rest;
      if (!email) throw new Error('Usage: executions <email>');
      return { kind: 'executions', email };
    }
    case 'list':
      return { kind: 'list' };
    default:
      throw new Error(
        `Unknown command "${verb ?? '(none)'}". Try: create | promote | demote | assign | unassign | reset-totp | executions | list`,
      );
  }
}

async function findRepo(prisma: PrismaClient, ref: string) {
  // Accept either UUID id or full name (owner/name) so DEVOPS can paste from
  // the UI URL or from git remotes without thinking about which is which.
  const byId = await prisma.repository.findUnique({ where: { id: ref } });
  if (byId) return byId;
  const byFullName = await prisma.repository.findUnique({ where: { fullName: ref } });
  if (byFullName) return byFullName;
  throw new Error(`Repository not found: ${ref}`);
}

async function findUser(prisma: PrismaClient, email: string) {
  const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
  if (!user) throw new Error(`User not found: ${email}`);
  return user;
}

async function main() {
  const cmd = parseArgs(process.argv.slice(2));
  const prisma = new PrismaClient();
  try {
    switch (cmd.kind) {
      case 'create': {
        const passwordHash = await AuthService.hashPassword(cmd.password);
        const user = await prisma.user.upsert({
          where: { email: cmd.email.toLowerCase() },
          create: {
            email: cmd.email.toLowerCase(),
            passwordHash,
            role: cmd.role,
            displayName: cmd.displayName ?? null,
            isActive: true,
          },
          update: { passwordHash, role: cmd.role, isActive: true, displayName: cmd.displayName ?? undefined },
        });
        console.log(`✅  ${user.email} ready · role ${user.role} · id ${user.id}`);
        break;
      }
      case 'promote':
      case 'demote': {
        const user = await findUser(prisma, cmd.email);
        const target = cmd.kind === 'promote' ? 'DEVOPS' : 'NORMAL';
        if (cmd.kind === 'demote' && user.role === 'DEVOPS') {
          // Last-admin protection: refuse if this is the only active DEVOPS.
          const otherDevopsCount = await prisma.user.count({
            where: { role: 'DEVOPS', isActive: true, id: { not: user.id } },
          });
          if (otherDevopsCount === 0) {
            throw new Error('Refusing to demote the last active DEVOPS — promote another user first.');
          }
        }
        const updated = await prisma.user.update({
          where: { id: user.id },
          data: { role: target },
        });
        console.log(`✅  ${updated.email} is now ${updated.role}.`);
        break;
      }
      case 'assign': {
        const user = await findUser(prisma, cmd.email);
        const repo = await findRepo(prisma, cmd.repoRef);
        // Idempotent upsert — re-assigning an already-assigned user is a no-op.
        await prisma.repositoryAssignment.upsert({
          where: { repositoryId_userId: { repositoryId: repo.id, userId: user.id } },
          create: { repositoryId: repo.id, userId: user.id },
          update: {},
        });
        console.log(`✅  ${repo.fullName} → ${user.email}`);
        break;
      }
      case 'unassign': {
        const user = await findUser(prisma, cmd.email);
        const repo = await findRepo(prisma, cmd.repoRef);
        const removed = await prisma.repositoryAssignment.deleteMany({
          where: { repositoryId: repo.id, userId: user.id },
        });
        if (removed.count === 0) {
          console.log(`(no-op — ${user.email} wasn't assigned to ${repo.fullName})`);
        } else {
          console.log(`✅  ${repo.fullName} no longer assigned to ${user.email}`);
        }
        break;
      }
      case 'reset-totp': {
        const user = await findUser(prisma, cmd.email);
        await prisma.user.update({
          where: { id: user.id },
          data: {
            totpEnabled: false,
            totpEnrolledAt: null,
            totpSecretCiphertext: null,
            totpSecretIv: null,
            totpSecretAuthTag: null,
          },
        });
        console.log(
          `✅  TOTP reset for ${user.email}. Delete the old Scandrix entry from your authenticator, then sign in again to re-enroll.`,
        );
        break;
      }
      case 'executions': {
        // Diagnostic: lists every QueryExecution attributable to the user
        // (either submittedById match, or legacy triggeredBy email match).
        // Useful when "the row disappeared from the UI" is reported — if
        // this still shows it, the bug is in the API/UI scoping, not in
        // the DB.
        const user = await findUser(prisma, cmd.email);
        const rows = await prisma.queryExecution.findMany({
          where: {
            OR: [{ submittedById: user.id }, { submittedById: null, triggeredBy: user.email }],
          },
          orderBy: { createdAt: 'desc' },
          take: 50,
          select: {
            id: true,
            status: true,
            submittedById: true,
            approvedById: true,
            triggeredBy: true,
            createdAt: true,
            sqlExecuted: true,
            rejectionReason: true,
          },
        });
        if (rows.length === 0) {
          console.log(`(no executions for ${user.email})`);
        } else {
          console.log(`${rows.length} execution(s) for ${user.email} (id ${user.id}):`);
          for (const r of rows) {
            console.log(
              `  ${r.id.slice(0, 8)}  status=${r.status.padEnd(16)} submittedById=${r.submittedById ?? '∅'}  ${r.createdAt.toISOString()}`,
            );
            console.log(`    sql: ${r.sqlExecuted.slice(0, 80).replace(/\s+/g, ' ')}`);
            if (r.rejectionReason) console.log(`    reject: ${r.rejectionReason}`);
          }
        }
        break;
      }
      case 'list': {
        const users = await prisma.user.findMany({
          orderBy: { email: 'asc' },
          include: {
            assignedRepositories: {
              select: { fullName: true },
              orderBy: { fullName: 'asc' },
            },
          },
        });
        for (const u of users) {
          const repos = u.assignedRepositories.map((r) => r.fullName).join(', ') || '(none)';
          console.log(
            `${u.isActive ? '✓' : '✗'}  ${u.email.padEnd(30)}  ${u.role.padEnd(7)}  ${repos}`,
          );
        }
        break;
      }
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
