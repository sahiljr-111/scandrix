import { QUERY_SCHEDULER_POLICY } from '@scandrix/shared-types';

export interface MaintenanceWindowPolicy {
  startHour: number;
  endHour: number;
}

const DEFAULT_POLICY: MaintenanceWindowPolicy = {
  startHour: QUERY_SCHEDULER_POLICY.maintenanceWindowStartHour,
  endHour: QUERY_SCHEDULER_POLICY.maintenanceWindowEndHour,
};

export function maintenanceWindowStartFor(
  date: Date,
  policy: MaintenanceWindowPolicy = DEFAULT_POLICY,
): Date {
  return maintenanceWindowOccurrenceFor(date, policy).start;
}

export function maintenanceWindowOccurrenceFor(
  date: Date,
  policy: MaintenanceWindowPolicy = DEFAULT_POLICY,
): { start: Date; end: Date } {
  const { startHour, endHour } = policy;
  const start = new Date(date);
  start.setHours(startHour, 0, 0, 0);
  if (date.getTime() < start.getTime()) {
    start.setDate(start.getDate() - 1);
  }
  return { start, end: maintenanceWindowEndForStart(start, endHour) };
}

export function nextMaintenanceWindowStart(
  from: Date,
  policy: MaintenanceWindowPolicy = DEFAULT_POLICY,
): Date {
  const next = new Date(from);
  next.setHours(policy.startHour, 0, 0, 0);
  if (next.getTime() <= from.getTime()) next.setDate(next.getDate() + 1);
  return next;
}

export function sameMaintenanceWindow(
  a: Date,
  b: Date,
  policy: MaintenanceWindowPolicy = DEFAULT_POLICY,
): boolean {
  return (
    maintenanceWindowStartFor(a, policy).getTime() ===
    maintenanceWindowStartFor(b, policy).getTime()
  );
}

export function retryCountForMaintenanceWindow(input: {
  retryCount: number;
  rescheduledAt: Date | null;
  now: Date;
  policy?: MaintenanceWindowPolicy;
}): number {
  if (!input.rescheduledAt) return 0;
  return sameMaintenanceWindow(input.rescheduledAt, input.now, input.policy)
    ? input.retryCount
    : 0;
}

export function retryCountAfterRescheduledClaim(input: {
  retryCount: number;
  rescheduledAt: Date | null;
  now: Date;
  policy?: MaintenanceWindowPolicy;
}): number {
  return retryCountForMaintenanceWindow(input) + 1;
}

function maintenanceWindowEndForStart(start: Date, endHour: number): Date {
  const end = new Date(start);
  end.setHours(endHour, 0, 0, 0);
  if (end.getTime() <= start.getTime()) {
    end.setDate(end.getDate() + 1);
  }
  return end;
}
