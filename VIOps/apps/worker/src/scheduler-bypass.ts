export function bypassesProductionScheduler(targetDb: {
  environment?: string | null;
}): boolean {
  return targetDb.environment === 'STAGING';
}

export function shouldUseChunkedScheduler(
  chunkPlan: unknown,
  targetDb: { environment?: string | null },
): boolean {
  return chunkPlan !== null && bypassesProductionScheduler(targetDb) === false;
}
