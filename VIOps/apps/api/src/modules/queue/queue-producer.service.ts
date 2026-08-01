import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import {
  JOB_DEFAULTS,
  QUEUE_NAMES,
  type AnalyzeJobPayload,
  type CloneJobPayload,
  type DriftJobPayload,
  type InspectJobPayload,
  type OptimizeJobPayload,
  type ParseJobPayload,
  type QueryExecuteJobPayload,
  type ScanJobPayload,
} from './queue.constants';

@Injectable()
export class QueueProducerService {
  constructor(
    @InjectQueue(QUEUE_NAMES.REPO_CLONE) private readonly cloneQueue: Queue<CloneJobPayload>,
    @InjectQueue(QUEUE_NAMES.REPO_SCAN) private readonly scanQueue: Queue<ScanJobPayload>,
    @InjectQueue(QUEUE_NAMES.REPO_PARSE) private readonly parseQueue: Queue<ParseJobPayload>,
    @InjectQueue(QUEUE_NAMES.DB_INSPECT) private readonly inspectQueue: Queue<InspectJobPayload>,
    @InjectQueue(QUEUE_NAMES.DRIFT_DETECT) private readonly driftQueue: Queue<DriftJobPayload>,
    @InjectQueue(QUEUE_NAMES.QUERY_ANALYZE) private readonly analyzeQueue: Queue<AnalyzeJobPayload>,
    @InjectQueue(QUEUE_NAMES.OPTIMIZE) private readonly optimizeQueue: Queue<OptimizeJobPayload>,
    @InjectQueue(QUEUE_NAMES.QUERY_EXECUTE) private readonly executeQueue: Queue<QueryExecuteJobPayload>,
  ) {}

  enqueueClone(payload: CloneJobPayload) {
    return this.cloneQueue.add('clone', payload, {
      ...JOB_DEFAULTS,
      jobId: `clone-${payload.scanId}`,
    });
  }

  enqueueScan(payload: ScanJobPayload) {
    return this.scanQueue.add('scan', payload, {
      ...JOB_DEFAULTS,
      jobId: `scan-${payload.scanId}`,
    });
  }

  enqueueParse(payload: ParseJobPayload) {
    return this.parseQueue.add('parse', payload, {
      ...JOB_DEFAULTS,
      jobId: `parse-${payload.scanId}-${payload.serviceId}`,
    });
  }

  enqueueInspect(payload: InspectJobPayload) {
    return this.inspectQueue.add('inspect', payload, {
      ...JOB_DEFAULTS,
      jobId: `inspect-${payload.snapshotId}`,
    });
  }

  enqueueDrift(payload: DriftJobPayload) {
    return this.driftQueue.add('drift', payload, {
      ...JOB_DEFAULTS,
      jobId: `drift-${payload.reportId}`,
    });
  }

  enqueueAnalyze(payload: AnalyzeJobPayload) {
    return this.analyzeQueue.add('analyze', payload, {
      ...JOB_DEFAULTS,
      jobId: `analyze-${payload.analysisId}`,
    });
  }

  enqueueOptimize(payload: OptimizeJobPayload) {
    return this.optimizeQueue.add('optimize', payload, {
      ...JOB_DEFAULTS,
      jobId: `optimize-${payload.reportId}`,
    });
  }

  enqueueQueryExecute(payload: QueryExecuteJobPayload, opts: { delayMs?: number } = {}) {
    // BullMQ honors `delay` natively — at the scheduled time it transitions
    // from `delayed` to `waiting` and a worker picks it up.
    //
    // CRITICAL: attempts = 1 here on purpose. Execution jobs are user-approved
    // one-shots. Retrying a failed UPDATE/DELETE could double-apply rows —
    // exactly the kind of production incident this whole project exists to
    // prevent. If something fails, the user re-schedules manually.
    return this.executeQueue.add('execute', payload, {
      ...JOB_DEFAULTS,
      attempts: 1,
      jobId: `execute-${payload.executionId}`,
      ...(opts.delayMs ? { delay: opts.delayMs } : {}),
    });
  }
}
