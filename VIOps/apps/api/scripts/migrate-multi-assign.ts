/**
 * One-off migration: copy single-owner Repository.assignedUserId rows into
 * the new repository_assignments join table. Idempotent — re-running is
 * safe because we upsert on the composite primary key.
 *
 * Run BEFORE the schema push that drops the legacy `assigned_user_id` column.
 *
 *   pnpm --filter @scandrix/api scandrix:migrate-multi-assign
 */

import 'reflect-metadata';
import { loadConfig } from '@scandrix/config';
import { PrismaClient } from '@scandrix/db';

loadConfig();

async function main() {
  const prisma = new PrismaClient();
  try {
    // Use $queryRawUnsafe because the strongly-typed model no longer has
    // `assignedUserId` in TypeScript — it's only in the DB until the next
    // push drops it.
    const rows = await prisma.$queryRawUnsafe<
      Array<{ id: string; assigned_user_id: string | null }>
    >(
      "SELECT id, assigned_user_id FROM repositories WHERE assigned_user_id IS NOT NULL",
    );

    if (rows.length === 0) {
      console.log('No legacy single-owner assignments to migrate.');
      return;
    }

    console.log(`Migrating ${rows.length} legacy assignment(s)…`);
    let copied = 0;
    let skipped = 0;
    for (const row of rows) {
      if (!row.assigned_user_id) continue;
      const result = await prisma.repositoryAssignment.upsert({
        where: {
          repositoryId_userId: { repositoryId: row.id, userId: row.assigned_user_id },
        },
        create: { repositoryId: row.id, userId: row.assigned_user_id },
        update: {},
      });
      if (result.assignedAt) copied++;
      else skipped++;
    }
    console.log(`✅  Migrated ${copied} assignment(s) (${skipped} already existed).`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
