/**
 * One-off bootstrap script to create the first DEVOPS user. Run after the
 * very first deployment (or after a meta-DB reset). Idempotent: if a user
 * with the configured email already exists, the script promotes them to
 * DEVOPS + resets their password, rather than failing.
 *
 *   pnpm --filter @scandrix/api scandrix:bootstrap-admin
 *
 * Reads BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD from the workspace
 * .env. Both are required; neither is read at runtime by the API.
 *
 * Subsequent admin moves (promoting another user to DEVOPS, demoting, etc.)
 * are deliberately CLI-only in v1 — see `scandrix:promote` below.
 */

import 'reflect-metadata';
import { PrismaClient } from '@scandrix/db';
import { loadConfig } from '@scandrix/config';
import { AuthService } from '../src/modules/auth/auth.service';

async function main() {
  const cfg = loadConfig();
  if (!cfg.BOOTSTRAP_ADMIN_EMAIL || !cfg.BOOTSTRAP_ADMIN_PASSWORD) {
    console.error(
      'Set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD in .env before running this script.',
    );
    process.exit(1);
  }

  const email = cfg.BOOTSTRAP_ADMIN_EMAIL.toLowerCase();
  const prisma = new PrismaClient();
  try {
    const passwordHash = await AuthService.hashPassword(cfg.BOOTSTRAP_ADMIN_PASSWORD);
    const user = await prisma.user.upsert({
      where: { email },
      create: {
        email,
        passwordHash,
        role: 'DEVOPS',
        isActive: true,
        displayName: 'Bootstrap admin',
      },
      update: {
        passwordHash,
        role: 'DEVOPS',
        isActive: true,
      },
    });
    console.log(`✅  DEVOPS user ready:  ${user.email}  (id ${user.id})`);
    console.log(
      'You can now log in at the web app. Clear BOOTSTRAP_ADMIN_PASSWORD from .env after first login.',
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Bootstrap failed:', err);
  process.exit(1);
});
