import { ConflictException } from '@nestjs/common';
import { ScheduleSlotService } from './schedule-slot.service';

/**
 * Per-DB scheduling slot tests.
 *
 *   - suggestNextSlot: empty queue → next midnight; non-empty → first 1h slot
 *     that doesn't conflict with existing scheduled times.
 *   - assertNoConflict: enforces the ±1h rule per DB, skips SAFE/LOW.
 *   - DBs are isolated: scheduling against DB-A is invisible to DB-B.
 *
 * Unit tests with a stubbed Prisma — no DB I/O. We exercise the slot logic
 * directly; the DB-side query shape is the boring part and trivially correct.
 */

interface OccupiedRow {
  id: string;
  targetDbId: string;
  riskLevel: 'SAFE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  scheduledAt: Date;
  status: 'PENDING_APPROVAL' | 'QUEUED' | 'RUNNING';
}

const HOUR = 60 * 60 * 1000;

function makeService(rows: OccupiedRow[]) {
  // Mimic the where-clause shape we care about: targetDbId + status set +
  // assessment.riskLevel set + optional exclude id. The unit test doesn't
  // need to be exhaustive about Prisma's full filter grammar — just enough
  // to discriminate between "rows for this DB" and "rows for another DB".
  const matchRow = (
    r: OccupiedRow,
    where: {
      frozenTargetDbId: string;
      id?: { not: string };
      assessment?: { riskLevel?: { in: string[] } };
    },
  ) => {
    if (r.targetDbId !== where.frozenTargetDbId) return false;
    if (where.id?.not === r.id) return false;
    const riskFilter = where.assessment?.riskLevel?.in;
    if (riskFilter && !riskFilter.includes(r.riskLevel)) return false;
    return true;
  };
  const prismaMock = {
    queryExecution: {
      findMany: jest.fn().mockImplementation(({ where }: { where: never }) => {
        const matched = rows.filter((r) => matchRow(r, where));
        return Promise.resolve(
          matched.map((r) => ({ scheduledAt: r.scheduledAt, status: r.status })),
        );
      }),
    },
  };
  return new ScheduleSlotService(prismaMock as never);
}

describe('ScheduleSlotService.suggestNextSlot', () => {
  it('Empty DB → next midnight (server local TZ)', async () => {
    const service = makeService([]);
    const now = new Date('2026-06-03T15:00:00');
    const slot = await service.suggestNextSlot('db-A', now);
    expect(slot.getHours()).toBe(0);
    expect(slot.getMinutes()).toBe(0);
    expect(slot.getSeconds()).toBe(0);
    expect(slot.getTime()).toBeGreaterThan(now.getTime());
  });

  it('Stacked slots {00,01,02} → next free is 03:00', async () => {
    const dbA = 'db-A';
    const now = new Date('2026-06-03T15:00:00');
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(0, 0, 0, 0);
    const rows: OccupiedRow[] = [
      { id: 'e1', targetDbId: dbA, riskLevel: 'HIGH', status: 'QUEUED', scheduledAt: tomorrow },
      {
        id: 'e2',
        targetDbId: dbA,
        riskLevel: 'HIGH',
        status: 'QUEUED',
        scheduledAt: new Date(tomorrow.getTime() + 1 * HOUR),
      },
      {
        id: 'e3',
        targetDbId: dbA,
        riskLevel: 'MEDIUM',
        status: 'PENDING_APPROVAL',
        scheduledAt: new Date(tomorrow.getTime() + 2 * HOUR),
      },
    ];
    const service = makeService(rows);
    const slot = await service.suggestNextSlot(dbA, now);
    expect(slot.getTime()).toBe(tomorrow.getTime() + 3 * HOUR);
  });

  it('Different DBs are independent — DB-B sees no conflicts even when DB-A is full', async () => {
    const now = new Date('2026-06-03T15:00:00');
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(0, 0, 0, 0);
    const rows: OccupiedRow[] = [
      { id: 'e1', targetDbId: 'db-A', riskLevel: 'HIGH', status: 'QUEUED', scheduledAt: tomorrow },
      {
        id: 'e2',
        targetDbId: 'db-A',
        riskLevel: 'HIGH',
        status: 'QUEUED',
        scheduledAt: new Date(tomorrow.getTime() + HOUR),
      },
    ];
    const service = makeService(rows);
    const slot = await service.suggestNextSlot('db-B', now);
    // DB-B is empty from its own perspective → next midnight.
    expect(slot.getTime()).toBe(tomorrow.getTime());
  });

  it('SAFE/LOW scheduled rows do not occupy slots (only HIGH/MED/CRITICAL participate)', async () => {
    const now = new Date('2026-06-03T15:00:00');
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(0, 0, 0, 0);
    const rows: OccupiedRow[] = [
      { id: 'e1', targetDbId: 'db-A', riskLevel: 'LOW', status: 'QUEUED', scheduledAt: tomorrow },
      {
        id: 'e2',
        targetDbId: 'db-A',
        riskLevel: 'SAFE',
        status: 'QUEUED',
        scheduledAt: new Date(tomorrow.getTime() + HOUR),
      },
    ];
    const service = makeService(rows);
    const slot = await service.suggestNextSlot('db-A', now);
    // Empty queue from the serialized-set perspective → next midnight.
    expect(slot.getTime()).toBe(tomorrow.getTime());
  });
});

describe('ScheduleSlotService.assertNoConflict', () => {
  it('SAFE/LOW always pass through — no slot reservation', async () => {
    const service = makeService([]);
    await expect(
      service.assertNoConflict('db-A', new Date('2026-06-04T00:00:00'), 'LOW'),
    ).resolves.toBeUndefined();
    await expect(
      service.assertNoConflict('db-A', new Date('2026-06-04T00:00:00'), 'SAFE'),
    ).resolves.toBeUndefined();
  });

  it('Exactly 1 hour apart → allowed (the boundary is exclusive)', async () => {
    const occupied = new Date('2026-06-04T00:00:00');
    const proposed = new Date('2026-06-04T01:00:00');
    const service = makeService([
      {
        id: 'e1',
        targetDbId: 'db-A',
        riskLevel: 'HIGH',
        status: 'QUEUED',
        scheduledAt: occupied,
      },
    ]);
    await expect(service.assertNoConflict('db-A', proposed, 'HIGH')).resolves.toBeUndefined();
  });

  it('Less than 1 hour apart → 409 with suggestion', async () => {
    const occupied = new Date('2026-06-04T00:00:00');
    const proposed = new Date('2026-06-04T00:30:00'); // 30 minutes after
    const service = makeService([
      {
        id: 'e1',
        targetDbId: 'db-A',
        riskLevel: 'HIGH',
        status: 'QUEUED',
        scheduledAt: occupied,
      },
    ]);
    await expect(service.assertNoConflict('db-A', proposed, 'HIGH')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('Excludes the named execution (so a reschedule of an existing row doesn\'t conflict with itself)', async () => {
    const occupied = new Date('2026-06-04T00:00:00');
    const service = makeService([
      {
        id: 'self',
        targetDbId: 'db-A',
        riskLevel: 'HIGH',
        status: 'PENDING_APPROVAL',
        scheduledAt: occupied,
      },
    ]);
    await expect(
      service.assertNoConflict('db-A', occupied, 'HIGH', 'self'),
    ).resolves.toBeUndefined();
  });
});
