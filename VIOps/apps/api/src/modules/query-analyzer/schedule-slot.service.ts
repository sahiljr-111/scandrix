import { ConflictException, Injectable } from '@nestjs/common';
import type { QueryRiskLevel } from '@scandrix/shared-types';
import { QUERY_SCHEDULER_POLICY } from '@scandrix/shared-types';
import { PrismaService } from '../../common/prisma/prisma.service';

/**
 * Per-database scheduling + execution serialization for HIGH/MEDIUM/CRITICAL
 * queries. Two queries on the same target DB cannot be scheduled within 1 hour
 * of each other; the worker further enforces strict serial execution + a 60s
 * RDS-stabilization cooldown (see execute.processor.ts).
 *
 * Risk levels NOT in this set (SAFE, LOW) bypass the queue entirely — they
 * have always been "execute now" with no slot reservation, and we keep that.
 */
export const SERIALIZED_RISK_LEVELS: QueryRiskLevel[] =
  QUERY_SCHEDULER_POLICY.serializedRiskLevels;

const SLOT_MS = QUERY_SCHEDULER_POLICY.slotSpacingMs;
/** Suggestions must be at least this far in the future so the user has time to act on them. */
const MIN_LEAD_MS = 60 * 1000;
/** Bounded search so a deeply-saturated queue can't make us walk forever. */
const SEARCH_HORIZON_HOURS = 24 * 7;

/** Statuses that hold a scheduling slot. Once a row leaves these, the slot frees. */
const ACTIVE_STATUSES = ['PENDING_APPROVAL', 'QUEUED', 'RUNNING'] as const;

@Injectable()
export class ScheduleSlotService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Returns the next free scheduling slot for HIGH/MEDIUM/CRITICAL queries on
   * the given DB. Walks the 1-hour grid anchored at the next midnight (server
   * local TZ — should be IST in prod), skipping any slot whose ±1h window
   * overlaps an active execution on that DB.
   *
   * Special case: if the DB queue is completely empty, returns the next
   * midnight directly. This keeps "first query of the night" submissions
   * inside the off-peak window by default (matches the UI hint
   * "Off-peak required, e.g., 02:00–04:00 IST").
   */
  async suggestNextSlot(targetDbId: string, now: Date = new Date()): Promise<Date> {
    const occupied = await this.fetchOccupiedTimes(targetDbId);
    const baseMidnight = nextMidnight(now);

    if (occupied.length === 0) return baseMidnight;

    for (let h = 0; h < SEARCH_HORIZON_HOURS; h++) {
      const t = new Date(baseMidnight.getTime() + h * SLOT_MS);
      if (t.getTime() < now.getTime() + MIN_LEAD_MS) continue;
      if (!hasConflict(occupied, t)) return t;
    }
    // Defensive: with a 1h grid and 7-day horizon, finding zero free slots
    // would mean 168 active scheduled executions on a single DB — well past
    // any realistic operational state. Surface clearly if it ever happens.
    throw new Error(
      `Could not find a free scheduling slot for target DB ${targetDbId} in the next ${SEARCH_HORIZON_HOURS} hours.`,
    );
  }

  /**
   * Returns the list of currently-occupied slots on a DB. Used by the UI to
   * show the user what times are already taken on this database.
   */
  async listOccupiedSlots(
    targetDbId: string,
  ): Promise<Array<{ scheduledAt: string; status: string }>> {
    const rows = await this.prisma.queryExecution.findMany({
      where: {
        frozenTargetDbId: targetDbId,
        scheduledAt: { not: null },
        status: { in: ACTIVE_STATUSES as unknown as ('PENDING_APPROVAL' | 'QUEUED' | 'RUNNING')[] },
        assessment: { riskLevel: { in: SERIALIZED_RISK_LEVELS } },
      },
      select: { scheduledAt: true, status: true },
      orderBy: { scheduledAt: 'asc' },
    });
    return rows
      .filter((r) => r.scheduledAt !== null)
      .map((r) => ({ scheduledAt: (r.scheduledAt as Date).toISOString(), status: r.status }));
  }

  /**
   * Throws 409 if the proposed `scheduledAt` falls within ±1h of any active
   * HIGH/MEDIUM/CRITICAL execution on the same DB. The error message includes
   * the nearest free slot so the UI can offer a one-click fix.
   *
   * `excludeExecutionId` lets the caller exclude the row that's currently
   * being rescheduled (the row's own slot shouldn't conflict with itself).
   */
  async assertNoConflict(
    targetDbId: string,
    scheduledAt: Date,
    riskLevel: QueryRiskLevel,
    excludeExecutionId?: string,
  ): Promise<void> {
    if (!SERIALIZED_RISK_LEVELS.includes(riskLevel)) return;
    const occupied = await this.fetchOccupiedTimes(targetDbId, excludeExecutionId);
    if (!hasConflict(occupied, scheduledAt)) return;
    const suggestion = await this.suggestNextSlot(targetDbId, scheduledAt);
    throw new ConflictException(
      `That time conflicts with another HIGH/MEDIUM/CRITICAL query already scheduled on this database (queries must be at least 1 hour apart per DB). Nearest free slot: ${suggestion.toISOString()}.`,
    );
  }

  private async fetchOccupiedTimes(
    targetDbId: string,
    excludeExecutionId?: string,
  ): Promise<Date[]> {
    const rows = await this.prisma.queryExecution.findMany({
      where: {
        frozenTargetDbId: targetDbId,
        scheduledAt: { not: null },
        status: { in: ACTIVE_STATUSES as unknown as ('PENDING_APPROVAL' | 'QUEUED' | 'RUNNING')[] },
        ...(excludeExecutionId ? { id: { not: excludeExecutionId } } : {}),
        assessment: { riskLevel: { in: SERIALIZED_RISK_LEVELS } },
      },
      select: { scheduledAt: true },
    });
    return rows
      .map((r) => r.scheduledAt)
      .filter((t): t is Date => t !== null);
  }
}

function hasConflict(occupied: Date[], t: Date): boolean {
  return occupied.some((s) => Math.abs(s.getTime() - t.getTime()) < SLOT_MS);
}

/**
 * Returns the next clock-midnight strictly after `from`. Uses the server's
 * local timezone (production runs in IST), which matches the off-peak window
 * the UI references. `setHours(0,0,0,0)` rolls back to today's midnight; we
 * add a day so the returned value is always in the future.
 */
function nextMidnight(from: Date): Date {
  const m = new Date(from);
  m.setHours(0, 0, 0, 0);
  if (m.getTime() <= from.getTime()) {
    m.setDate(m.getDate() + 1);
  }
  return m;
}
