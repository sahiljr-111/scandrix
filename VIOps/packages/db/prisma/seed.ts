import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  // Phase 1 seed is intentionally minimal. Repositories are onboarded via API,
  // not seeded — to keep credential handling consistent with production flow.
  console.log('Seed complete (Phase 1: no fixtures).');
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
