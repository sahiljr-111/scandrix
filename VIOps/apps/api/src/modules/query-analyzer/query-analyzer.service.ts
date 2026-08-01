import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type {
  InspectedColumn,
  InspectedIndex,
  InspectedIndexColumn,
  InspectedTable,
  NormalizedDataType,
  QueryChunkPlan,
  QueryRiskLevel,
} from '@scandrix/shared-types';
import { QUERY_SCHEDULER_POLICY } from '@scandrix/shared-types';
import { loadConfig } from '@scandrix/config';
import { extractReferencedTables, validateQuery } from '@scandrix/query-validator';
import { PrismaService } from '../../common/prisma/prisma.service';
import type { CurrentUser } from '../auth/decorators/current-user.decorator';
import { TotpService } from '../auth/totp.service';
import { QueueProducerService } from '../queue/queue-producer.service';
import { ChunkPlannerService } from './chunk-planner.service';
import { LiveSchemaService } from './live-schema.service';
import { NlToSqlService } from './nl-to-sql.service';
import { ScheduleSlotService } from './schedule-slot.service';
import type { AnalyzeQueryDto, ExecuteAssessmentDto } from './dto/analyze-query.dto';

const HIGH_RISK_LEVELS: QueryRiskLevel[] = ['MEDIUM', 'HIGH', 'CRITICAL'];
// Phase 4 step-up: any approval / direct-execute of one of these risk levels
// re-prompts the DEVOPS actor for a fresh TOTP code, on top of their session
// auth. Session-only auth is enough for SAFE/LOW reviews; CRITICAL DB
// operations get a second factor right at the moment of action.
const STEP_UP_RISK_LEVELS: QueryRiskLevel[] = ['HIGH', 'CRITICAL'];

/**
 * Grace period applied to "Execute now" clicks (when no explicit scheduledAt
 * is provided). The job sits in BullMQ's `delayed` set for this long,
 * cancellable from the UI. After it elapses, the worker picks it up.
 *
 * Rationale: production change windows are unforgiving — even SAFE queries
 * deserve a moment of "wait, did I actually mean that?". 60s is short enough
 * to feel responsive, long enough to abort on second thought.
 */
const EXECUTE_NOW_GRACE_MS = 60_000;
const DEFAULT_EXECUTION_MAX_DURATION_MS = QUERY_SCHEDULER_POLICY.defaultMaxExecutionDurationMs;

function isStagingAssessmentTarget(assessment: {
  targetDb?: { environment?: string | null } | null;
}): boolean {
  return assessment.targetDb?.environment === 'STAGING';
}

function hasCloudWatchProviderEnabled(): boolean {
  return loadConfig().RDS_HEALTH_PROVIDER === 'CLOUDWATCH';
}

function normalizeConfigText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function describeMissingCloudWatchMapping(assessment: {
  targetDb?: {
    label?: string | null;
    awsRegion?: string | null;
    rdsResourceType?: 'DB_INSTANCE' | 'AURORA_CLUSTER' | null;
    rdsDbInstanceIdentifier?: string | null;
    rdsDbClusterIdentifier?: string | null;
  } | null;
}): string | null {
  const target = assessment.targetDb;
  if (!target) return 'target database mapping is missing from the assessment.';
  const label = target.label ?? 'target database';
  if (!normalizeConfigText(target.awsRegion)) {
    return `Missing RDS CloudWatch mapping for ${label}: awsRegion is required.`;
  }
  if (!target.rdsResourceType) {
    return `Missing RDS CloudWatch mapping for ${label}: rdsResourceType is required.`;
  }
  if (
    target.rdsResourceType === 'DB_INSTANCE' &&
    !normalizeConfigText(target.rdsDbInstanceIdentifier)
  ) {
    return `Missing RDS CloudWatch mapping for ${label}: rdsDbInstanceIdentifier is required for DB_INSTANCE.`;
  }
  if (
    target.rdsResourceType === 'AURORA_CLUSTER' &&
    !normalizeConfigText(target.rdsDbClusterIdentifier)
  ) {
    return `Missing RDS CloudWatch mapping for ${label}: rdsDbClusterIdentifier is required for AURORA_CLUSTER.`;
  }
  return null;
}

@Injectable()
export class QueryAnalyzerService {
  private readonly logger = new Logger(QueryAnalyzerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly nlToSql: NlToSqlService,
    private readonly queue: QueueProducerService,
    private readonly liveSchema: LiveSchemaService,
    private readonly totp: TotpService,
    private readonly scheduleSlot: ScheduleSlotService,
    private readonly chunkPlanner: ChunkPlannerService,
  ) {}

  async analyze(input: AnalyzeQueryDto, user: CurrentUser) {
    const target = await this.prisma.targetDatabase.findUnique({ where: { id: input.targetDbId } });
    if (!target) throw new NotFoundException(`Target database ${input.targetDbId} not found.`);

    const snapshot = await this.loadLatestSnapshot(target.id);
    if (!snapshot) {
      throw new BadRequestException(
        `No completed schema snapshot for '${target.label}'. Run a scan or click 'Inspect' on the target DB first.`,
      );
    }

    const schemaTables = rehydrateTables(snapshot.tables);

    let sql: string;
    let intent: string;
    let aiProvider: string | null = null;
    let aiModel: string | null = null;

    if (input.mode === 'NL') {
      try {
        const out = await this.nlToSql.translate({
          naturalLanguage: input.input,
          databaseName: target.databaseName,
          tables: schemaTables,
        });
        sql = out.sql;
        intent = out.intent;
        aiProvider = out.provider;
        aiModel = out.model;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'NL→SQL translation failed.';
        // Persist the assessment in a failed state so the user sees what happened.
        return this.prisma.queryAssessment.create({
          data: {
            targetDbId: target.id,
            snapshotId: snapshot.id,
            mode: 'NL',
            userInput: input.input,
            generatedSql: '',
            riskLevel: 'CRITICAL',
            safetyScore: 0,
            errorMessage: message,
          },
          include: {
            issues: true,
            targetDb: { select: { id: true, label: true, environment: true, host: true, databaseName: true } },
          },
        });
      }
    } else {
      sql = input.input.trim();
      intent = 'User-provided SQL.';
    }

    // Always validate against LIVE INFORMATION_SCHEMA for the tables this SQL
    // touches. The stored snapshot is point-in-time and goes stale after any
    // DDL — including DDL Scandrix itself just executed — which caused false
    // "column already exists" / "column missing" reports.
    //
    // We only fall back to the snapshot when the live read can't be performed
    // (DB unreachable, credentials missing, SQL unparseable). The snapshot is
    // never authoritative anymore — just a safety net.
    const referencedTables = extractReferencedTables(sql);
    let validationTables = schemaTables;
    if (referencedTables.length > 0) {
      const live = await this.liveSchema.fetchTables(target.id, referencedTables);
      if (live !== null) {
        validationTables = mergeLiveOverSnapshot(schemaTables, live);
      }
    }

    const result = validateQuery({
      sql,
      schema: {
        databaseName: target.databaseName,
        tables: validationTables,
      },
    });

    const assessment = await this.prisma.queryAssessment.create({
      data: {
        targetDbId: target.id,
        snapshotId: snapshot.id,
        mode: input.mode,
        userInput: input.input,
        intent,
        generatedSql: sql,
        optimizedSql: result.optimizedSql,
        rollbackSql: result.rollbackSql,
        riskLevel: result.riskLevel,
        safetyScore: result.safetyScore,
        recommendations: summarizeRecommendations(result.issues),
        estimatedImpact: result.estimatedImpact as unknown as object,
        executionRecommendation: result.executionRecommendation,
        suggestedWindow: result.suggestedWindow,
        monitoringNotes: result.monitoringNotes,
        aiProvider,
        aiModel,
        // Phase 1 RBAC: stamp the authenticated user onto the assessment so
        // the eventual Approvals queue + audit views know who wrote it.
        // Pre-Phase-1 rows have createdBy = 'system'; we leave those alone.
        createdBy: user.email,
        issues: {
          create: result.issues.map((i) => ({
            severity: i.severity,
            category: i.category,
            tableName: i.tableName,
            columnName: i.columnName,
            message: i.message,
            recommendation: i.recommendation,
            // Prisma's nullable Json columns reject a literal `null` — they
            // want `Prisma.JsonNull` for "explicit DB NULL" or `undefined` to
            // mean "leave default = DB NULL". We just omit the field when the
            // upstream details aren't set.
            details:
              i.details === null || i.details === undefined
                ? undefined
                : (i.details as object),
          })),
        },
      },
      include: {
        issues: true,
        targetDb: { select: { id: true, label: true, environment: true, host: true, databaseName: true } },
      },
    });

    return assessment;
  }

  async listAssessments(targetDbId?: string, createdByEmail?: string) {
    return this.prisma.queryAssessment.findMany({
      where: {
        ...(targetDbId ? { targetDbId } : {}),
        ...(createdByEmail ? { createdBy: createdByEmail } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { targetDb: { select: { id: true, label: true, environment: true, databaseName: true } } },
    });
  }

  async getAssessment(id: string) {
    const row = await this.prisma.queryAssessment.findUnique({
      where: { id },
      include: {
        issues: true,
        executions: { orderBy: { createdAt: 'desc' } },
        targetDb: { select: { id: true, label: true, environment: true, host: true, databaseName: true } },
      },
    });
    if (!row) throw new NotFoundException(`Assessment ${id} not found.`);
    return row;
  }

  /**
   * DEVOPS self-execute (the old "schedule" path). Creates a row already in
   * QUEUED status and immediately enqueues it. The route guard (@Roles
   * DEVOPS) keeps normal users out — they go through `submitForReview` below.
   */
  async schedule(assessmentId: string, input: ExecuteAssessmentDto, user: CurrentUser) {
    const assessment = await this.assertExecutableAssessment(assessmentId);
    const stagingBypass = isStagingAssessmentTarget(assessment);
    this.assertCloudWatchMappingIfRequired(assessment);

    if (
      HIGH_RISK_LEVELS.includes(assessment.riskLevel) &&
      (!input.approvalNote || input.approvalNote.trim().length < 10)
    ) {
      throw new BadRequestException(
        `Risk level ${assessment.riskLevel} requires an approval note (min 10 chars) acknowledging the risks.`,
      );
    }

    // Step-up TOTP: HIGH/CRITICAL direct-execute requires the DEVOPS actor
    // to re-prove possession of the second factor right now. Session-only
    // auth (a still-valid cookie) is not enough to push prod-impacting DDL.
    const stepUpUsed = stagingBypass
      ? false
      : await this.maybeRequireStepUpTotp(
          user,
          assessment.riskLevel,
          input.stepUpTotpCode,
        );

    const scheduledAt = this.resolveScheduledAt(
      input.scheduledAt,
      assessment.riskLevel,
      stagingBypass,
    );
    // Per-DB 1-hour conflict window for HIGH/MEDIUM/CRITICAL. SAFE/LOW skip.
    // 409 here means another active execution on this DB is within ±1h of
    // the proposed time; the suggestion in the error tells the user where
    // the next free slot is.
    if (!stagingBypass) {
      await this.scheduleSlot.assertNoConflict(
        assessment.targetDbId,
        scheduledAt,
        assessment.riskLevel,
      );
    }
    const { sql, hash } = this.freezeSql(assessment);
    const chunkPlan = stagingBypass
      ? null
      : await this.prepareChunkPlan({
          targetDbId: assessment.targetDbId,
          riskLevel: assessment.riskLevel,
          sql,
          chunkSize: input.chunkSize,
        });
    const checkpoint = chunkPlan ? this.chunkPlanner.initialCheckpoint(chunkPlan) : null;

    const execution = await this.prisma.queryExecution.create({
      data: {
        assessmentId: assessment.id,
        sqlExecuted: sql,
        status: 'QUEUED',
        scheduledAt,
        nextEligibleAt: scheduledAt,
        attemptCount: 0,
        maxExecutionDurationMs: stagingBypass ? null : DEFAULT_EXECUTION_MAX_DURATION_MS,
        batchSize: chunkPlan?.chunkSize ?? null,
        pausedAt: null,
        pausedReason: null,
        rescheduledAt: null,
        windowEndsAt: stagingBypass ? null : this.computeWindowEndsAt(scheduledAt),
        checkpointData: checkpoint ? (checkpoint as unknown as object) : undefined,
        chunkingRequired: chunkPlan !== null,
        chunkPlan: chunkPlan ? (chunkPlan as unknown as object) : undefined,
        lastCompletedCursor: null,
        chunksCompleted: 0,
        totalExecutionSeconds: 0,
        retryCount: 0,
        lastPauseReason: null,
        approvalNote: input.approvalNote ?? null,
        triggeredBy: user.email,
        frozenSqlHash: hash,
        frozenTargetDbId: assessment.targetDbId,
        submittedById: user.id,
        // Self-approve: DEVOPS using the direct-execute path stamps both
        // submittedBy and approvedBy with their own id.
        approvedById: user.id,
        approvedAt: new Date(),
      },
    });

    await this.enqueueExecution(execution.id, scheduledAt);
    // Re-attach the step-up flag for the audit hook in the controller.
    return Object.assign(execution, {
      stepUpTotpUsed: stepUpUsed,
      stagingSchedulerBypass: stagingBypass,
    });
  }

  // ---- Phase 2 approval workflow ---------------------------------------

  /**
   * NORMAL users hit this instead of `schedule`. Creates a QueryExecution
   * row in PENDING_APPROVAL status with the SQL + targetDb frozen on it.
   * No BullMQ enqueue — the job sits in the Approvals queue until DEVOPS
   * acts on it.
   */
  async submitForReview(assessmentId: string, input: ExecuteAssessmentDto, user: CurrentUser) {
    const assessment = await this.assertExecutableAssessment(assessmentId);
    const stagingBypass = isStagingAssessmentTarget(assessment);
    this.assertCloudWatchMappingIfRequired(assessment);

    // Submitter must have written this assessment OR be DEVOPS (DEVOPS
    // submitting on behalf of someone is unusual but harmless). For NORMAL
    // users we further check that the assessment's createdBy email matches.
    if (user.role === 'NORMAL' && assessment.createdBy !== user.email) {
      throw new ForbiddenException(
        'You can only submit assessments you created. Re-analyze the query yourself first.',
      );
    }

    // For HIGH/MEDIUM the submitter explains why it's worth approving — the
    // text shows up in the Approvals queue for DEVOPS.
    if (
      HIGH_RISK_LEVELS.includes(assessment.riskLevel) &&
      (!input.approvalNote || input.approvalNote.trim().length < 10)
    ) {
      throw new BadRequestException(
        `Risk level ${assessment.riskLevel} requires a justification (min 10 chars) for the reviewer.`,
      );
    }

    const requestedScheduledAt = input.scheduledAt
      ? this.parseScheduledAt(input.scheduledAt)
      : null;
    if (!stagingBypass && assessment.riskLevel === 'HIGH' && requestedScheduledAt === null) {
      throw new BadRequestException(
        'HIGH risk submissions must include a target execution time for the reviewer to evaluate.',
      );
    }

    // Per-DB 1h conflict check. Only when the submitter actually picked a
    // time — leaving it null is a valid "let the reviewer decide" signal for
    // MEDIUM (HIGH forces a time above, so this is reached only for MEDIUM
    // or CRITICAL with explicit scheduling).
    if (!stagingBypass && requestedScheduledAt) {
      await this.scheduleSlot.assertNoConflict(
        assessment.targetDbId,
        requestedScheduledAt,
        assessment.riskLevel,
      );
    }

    const { sql, hash } = this.freezeSql(assessment);
    const chunkPlan = stagingBypass
      ? null
      : await this.prepareChunkPlan({
          targetDbId: assessment.targetDbId,
          riskLevel: assessment.riskLevel,
          sql,
          chunkSize: input.chunkSize,
        });
    const checkpoint = chunkPlan ? this.chunkPlanner.initialCheckpoint(chunkPlan) : null;
    const execution = await this.prisma.queryExecution.create({
      data: {
        assessmentId: assessment.id,
        sqlExecuted: sql,
        status: 'PENDING_APPROVAL',
        scheduledAt: requestedScheduledAt,
        nextEligibleAt: requestedScheduledAt,
        attemptCount: 0,
        maxExecutionDurationMs: stagingBypass ? null : DEFAULT_EXECUTION_MAX_DURATION_MS,
        batchSize: chunkPlan?.chunkSize ?? null,
        pausedAt: null,
        pausedReason: null,
        rescheduledAt: null,
        windowEndsAt:
          !stagingBypass && requestedScheduledAt ? this.computeWindowEndsAt(requestedScheduledAt) : null,
        checkpointData: checkpoint ? (checkpoint as unknown as object) : undefined,
        chunkingRequired: chunkPlan !== null,
        chunkPlan: chunkPlan ? (chunkPlan as unknown as object) : undefined,
        lastCompletedCursor: null,
        chunksCompleted: 0,
        totalExecutionSeconds: 0,
        retryCount: 0,
        lastPauseReason: null,
        approvalNote: input.approvalNote ?? null,
        triggeredBy: user.email,
        frozenSqlHash: hash,
        frozenTargetDbId: assessment.targetDbId,
        submittedById: user.id,
      },
    });
    return Object.assign(execution, { stagingSchedulerBypass: stagingBypass });
  }

  /**
   * DEVOPS approves a PENDING_APPROVAL execution and enqueues it. Verifies
   * the frozen SQL hash still matches the assessment's current SQL — if
   * someone tampered with the assessment between submit and approve, we
   * abort. The reviewer can also override scheduledAt at approval time
   * (e.g., to push it into an off-peak window).
   */
  async approveExecution(
    executionId: string,
    approver: CurrentUser,
    overrideScheduledAt?: string,
    stepUpTotpCode?: string,
    overrideChunkSize?: number,
  ) {
    if (approver.role !== 'DEVOPS') {
      throw new ForbiddenException('Only DEVOPS can approve executions.');
    }
    const execution = await this.prisma.queryExecution.findUnique({
      where: { id: executionId },
      include: {
        assessment: {
          include: {
            targetDb: {
              select: {
                environment: true,
                label: true,
                awsRegion: true,
                rdsResourceType: true,
                rdsDbInstanceIdentifier: true,
                rdsDbClusterIdentifier: true,
                rdsInstanceIdentifierForHealth: true,
              },
            },
          },
        },
      },
    });
    if (!execution) throw new NotFoundException(`Execution ${executionId} not found.`);
    if (execution.status !== 'PENDING_APPROVAL') {
      throw new BadRequestException(
        `Execution is in status ${execution.status}; only PENDING_APPROVAL can be approved.`,
      );
    }
    const stagingBypass = isStagingAssessmentTarget(execution.assessment);

    // Defensive re-assert: an assessment can be marked errorMessage / fail
    // post-submit (e.g., live-schema validation flagged it later). Re-run the
    // executable check against the CURRENT assessment so we don't approve an
    // execution whose underlying assessment is no longer runnable.
    await this.assertExecutableAssessment(execution.assessmentId);
    this.assertCloudWatchMappingIfRequired(execution.assessment);

    // Step-up TOTP for HIGH/CRITICAL approvals. Done BEFORE any mutation so
    // a bad code doesn't leave half-done state. Verified against the live
    // user record (not the session JWT) so a freshly-disabled TOTP can't
    // be bypassed by an existing session.
    const stepUpUsed = stagingBypass
      ? false
      : await this.maybeRequireStepUpTotp(
          approver,
          execution.assessment.riskLevel,
          stepUpTotpCode,
        );

    // SQL-tamper check: recompute the hash of the assessment's *current* SQL
    // and compare to the snapshot taken at submit time. If they diverge,
    // someone (or something) edited the assessment after the user submitted
    // — we refuse to run it.
    const { hash: currentHash } = this.freezeSql(execution.assessment);
    if (execution.frozenSqlHash && execution.frozenSqlHash !== currentHash) {
      await this.prisma.queryExecution.update({
        where: { id: execution.id },
        data: {
          status: 'REJECTED',
          rejectionReason: 'SQL changed between submit and approval — re-submit required.',
          completedAt: new Date(),
        },
      });
      throw new BadRequestException(
        'SQL changed between submission and approval. The submission has been auto-rejected; ask the submitter to re-analyze and re-submit.',
      );
    }
    if (execution.frozenTargetDbId && execution.frozenTargetDbId !== execution.assessment.targetDbId) {
      await this.prisma.queryExecution.update({
        where: { id: execution.id },
        data: {
          status: 'REJECTED',
          rejectionReason: 'Target database changed between submit and approval — re-submit required.',
          completedAt: new Date(),
        },
      });
      throw new BadRequestException(
        'Target database changed between submission and approval. The submission has been auto-rejected.',
      );
    }

    const scheduledAt = this.resolveScheduledAt(
      overrideScheduledAt ?? execution.scheduledAt?.toISOString(),
      execution.assessment.riskLevel,
      stagingBypass,
    );

    // Per-DB 1h conflict check at approval time. Excludes the row being
    // approved so its own pending scheduledAt doesn't conflict with itself
    // (its slot is being moved, not duplicated).
    if (!stagingBypass) {
      await this.scheduleSlot.assertNoConflict(
        execution.assessment.targetDbId,
        scheduledAt,
        execution.assessment.riskLevel,
        execution.id,
      );
    }

    const { sql } = this.freezeSql(execution.assessment);
    const chunkPlan = stagingBypass
      ? null
      : await this.prepareChunkPlan({
          targetDbId: execution.assessment.targetDbId,
          riskLevel: execution.assessment.riskLevel,
          sql,
          chunkSize: overrideChunkSize ?? execution.batchSize,
        });
    const checkpoint = chunkPlan ? this.chunkPlanner.initialCheckpoint(chunkPlan) : null;

    // Race-safe transition: two DEVOPS clicking Approve/Reject on the same
    // row simultaneously must produce exactly one winner. We update with a
    // status precondition in the WHERE clause and inspect the row count —
    // if it's 0, someone else moved the row to a non-PENDING_APPROVAL state
    // between the read above and now. Throw so the loser sees a clean error
    // instead of "I clicked approve and got success but it didn't run".
    const flip = await this.prisma.queryExecution.updateMany({
      where: { id: execution.id, status: 'PENDING_APPROVAL' },
      data: {
        status: 'QUEUED',
        scheduledAt,
        nextEligibleAt: scheduledAt,
        windowEndsAt: stagingBypass ? null : this.computeWindowEndsAt(scheduledAt),
        checkpointData: checkpoint ? (checkpoint as unknown as object) : undefined,
        batchSize: chunkPlan?.chunkSize ?? null,
        chunkingRequired: chunkPlan !== null,
        chunkPlan: chunkPlan ? (chunkPlan as unknown as object) : undefined,
        lastCompletedCursor: null,
        chunksCompleted: 0,
        totalExecutionSeconds: 0,
        retryCount: 0,
        lastPauseReason: null,
        attemptCount: 0,
        maxExecutionDurationMs: stagingBypass ? null : DEFAULT_EXECUTION_MAX_DURATION_MS,
        approvedById: approver.id,
        approvedAt: new Date(),
      },
    });
    if (flip.count === 0) {
      throw new ConflictException(
        'This submission was just actioned by another reviewer. Refresh to see the current state.',
      );
    }
    const updated = await this.prisma.queryExecution.findUniqueOrThrow({
      where: { id: execution.id },
    });
    await this.enqueueExecution(updated.id, scheduledAt);
    return Object.assign(updated, {
      stepUpTotpUsed: stepUpUsed,
      stagingSchedulerBypass: stagingBypass,
    });
  }

  /** DEVOPS rejects a PENDING_APPROVAL execution with a required reason. */
  async rejectExecution(executionId: string, approver: CurrentUser, reason: string) {
    if (approver.role !== 'DEVOPS') {
      throw new ForbiddenException('Only DEVOPS can reject executions.');
    }
    const trimmed = reason?.trim() ?? '';
    if (trimmed.length < 5) {
      throw new BadRequestException('Rejection reason is required (min 5 characters).');
    }
    // Race-safe transition mirroring approveExecution: WHERE status=PENDING_APPROVAL
    // so a concurrent approve/reject can't both succeed. Loser gets 409.
    const flip = await this.prisma.queryExecution.updateMany({
      where: { id: executionId, status: 'PENDING_APPROVAL' },
      data: {
        status: 'REJECTED',
        rejectionReason: trimmed,
        approvedById: approver.id,
        approvedAt: new Date(),
        completedAt: new Date(),
      },
    });
    if (flip.count === 0) {
      // Could be: execution doesn't exist, OR it's already been actioned.
      // Disambiguate with a follow-up read so the message is useful.
      const exists = await this.prisma.queryExecution.findUnique({
        where: { id: executionId },
        select: { status: true },
      });
      if (!exists) throw new NotFoundException(`Execution ${executionId} not found.`);
      throw new ConflictException(
        `This submission was just actioned by another reviewer (now ${exists.status}). Refresh to see the current state.`,
      );
    }
    return this.prisma.queryExecution.findUniqueOrThrow({ where: { id: executionId } });
  }

  /**
   * Step-up TOTP enforcement for HIGH/CRITICAL approvals + direct executes.
   *
   * Returns:
   *   - `true`  if a step-up verification just happened (caller stamps this
   *             on the audit record)
   *   - `false` if step-up wasn't required for this risk level (low/safe)
   *
   * Throws:
   *   - 400 if the actor's TOTP isn't enabled (DEVOPS must enroll before
   *         approving prod-impacting changes — by Phase 3 design, every
   *         DEVOPS already has TOTP enrolled, but the guard catches edge
   *         cases like a future "admin-reset" that just cleared it).
   *   - 400 if no code was supplied for a HIGH/CRITICAL action.
   *   - 401 if the code doesn't verify against the stored secret.
   *
   * We load the user fresh from the DB rather than trusting the JWT claim,
   * so a TOTP secret rotation/disable takes effect immediately — there is
   * no "session was issued before TOTP was reset" hole.
   */
  private async maybeRequireStepUpTotp(
    actor: CurrentUser,
    riskLevel: QueryRiskLevel,
    code: string | undefined,
  ): Promise<boolean> {
    if (!STEP_UP_RISK_LEVELS.includes(riskLevel)) return false;

    const fresh = await this.prisma.user.findUnique({
      where: { id: actor.id },
      select: {
        totpEnabled: true,
        totpSecretCiphertext: true,
        totpSecretIv: true,
        totpSecretAuthTag: true,
      },
    });
    if (!fresh?.totpEnabled || !fresh.totpSecretCiphertext || !fresh.totpSecretIv || !fresh.totpSecretAuthTag) {
      throw new BadRequestException(
        'Two-factor authentication is required to approve HIGH or CRITICAL queries. Enroll at /setup-2fa first.',
      );
    }
    const trimmed = code?.trim() ?? '';
    if (!trimmed) {
      throw new BadRequestException(
        `Step-up verification required: enter the current 6-digit code from your authenticator before approving a ${riskLevel} query.`,
      );
    }
    let secret: string;
    try {
      secret = this.totp.decryptSecret({
        ciphertext: fresh.totpSecretCiphertext,
        iv: fresh.totpSecretIv,
        authTag: fresh.totpSecretAuthTag,
      });
    } catch (err) {
      this.logger.error(
        `Step-up TOTP secret decrypt failed for user ${actor.id}: ${err instanceof Error ? err.message : err}`,
      );
      throw new BadRequestException(
        'Could not verify step-up code. Contact a fellow DEVOPS to reset your TOTP and try again.',
      );
    }
    if (!this.totp.verify(secret, trimmed)) {
      throw new ForbiddenException('Invalid step-up code. Try again with the current code.');
    }
    return true;
  }

  // ---- shared assessment validation + enqueue helpers ------------------

  private async assertExecutableAssessment(assessmentId: string) {
    const assessment = await this.prisma.queryAssessment.findUnique({
      where: { id: assessmentId },
      include: {
        targetDb: {
          select: {
            environment: true,
            label: true,
            awsRegion: true,
            rdsResourceType: true,
            rdsDbInstanceIdentifier: true,
            rdsDbClusterIdentifier: true,
            rdsInstanceIdentifierForHealth: true,
          },
        },
      },
    });
    if (!assessment) throw new NotFoundException(`Assessment ${assessmentId} not found.`);
    if (assessment.errorMessage) {
      throw new BadRequestException(
        `Assessment is in a failed state (${assessment.errorMessage}). Re-analyze before executing.`,
      );
    }
    if (assessment.riskLevel === 'CRITICAL') {
      throw new BadRequestException(
        'CRITICAL queries are blocked from execution. Resolve the issues or use the optimized SQL.',
      );
    }
    return assessment;
  }

  private assertCloudWatchMappingIfRequired(assessment: {
    targetDb?: {
      environment?: string | null;
      label?: string | null;
      awsRegion?: string | null;
      rdsResourceType?: 'DB_INSTANCE' | 'AURORA_CLUSTER' | null;
      rdsDbInstanceIdentifier?: string | null;
      rdsDbClusterIdentifier?: string | null;
    } | null;
  }) {
    if (isStagingAssessmentTarget(assessment) || !hasCloudWatchProviderEnabled()) {
      return;
    }
    const missing = describeMissingCloudWatchMapping(assessment);
    if (missing) {
      throw new BadRequestException(
        `${missing} Configure the target database RDS mapping before scheduling PROD/OTHER executions in CLOUDWATCH mode.`,
      );
    }
  }

  /** Optimized SQL is preferred; falls back to the original. Hashed for the worker re-check. */
  private freezeSql(assessment: { optimizedSql: string | null; generatedSql: string }): {
    sql: string;
    hash: string;
  } {
    const sql = assessment.optimizedSql ?? assessment.generatedSql;
    const hash = createHash('sha256').update(sql).digest('hex');
    return { sql, hash };
  }

  private parseScheduledAt(raw: string): Date | null {
    const parsed = new Date(raw);
    if (!Number.isFinite(parsed.getTime())) {
      throw new BadRequestException(`Invalid scheduledAt: ${raw}`);
    }
    return parsed.getTime() > Date.now() + 1000 ? parsed : null;
  }

  private resolveScheduledAt(
    raw: string | undefined | null,
    riskLevel: QueryRiskLevel,
    bypassProductionScheduler = false,
  ): Date {
    let scheduledAt: Date | null = raw ? this.parseScheduledAt(raw) : null;
    if (!bypassProductionScheduler && riskLevel === 'HIGH' && scheduledAt === null) {
      throw new BadRequestException(
        'HIGH risk queries must be scheduled. Pick a future execution time.',
      );
    }
    // "Execute now" path: apply a grace window so the user can still cancel.
    if (scheduledAt === null) {
      scheduledAt = new Date(Date.now() + EXECUTE_NOW_GRACE_MS);
    }
    return scheduledAt;
  }

  private async enqueueExecution(executionId: string, scheduledAt: Date) {
    const delayMs = Math.max(0, scheduledAt.getTime() - Date.now());
    try {
      await this.queue.enqueueQueryExecute({ executionId }, { delayMs });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to enqueue execution.';
      await this.prisma.queryExecution.update({
        where: { id: executionId },
        data: { status: 'FAILED', errorMessage: message, completedAt: new Date() },
      });
      throw err;
    }
  }

  private computeWindowEndsAt(scheduledAt: Date): Date {
    const config = loadConfig();
    const start = new Date(scheduledAt);
    start.setHours(config.MAINTENANCE_WINDOW_START_HOUR, 0, 0, 0);
    if (scheduledAt.getTime() < start.getTime()) {
      start.setDate(start.getDate() - 1);
    }
    const end = new Date(start);
    end.setHours(config.MAINTENANCE_WINDOW_END_HOUR, 0, 0, 0);
    if (end.getTime() <= start.getTime()) {
      end.setDate(end.getDate() + 1);
    }
    if (scheduledAt.getTime() >= end.getTime()) {
      end.setDate(end.getDate() + 1);
    }
    return end;
  }

  /**
   * Lists executions with optional scoping. The `owner` filter is what
   * powers the "my history" view in /executions: both NORMAL and DEVOPS see
   * only what they personally submitted there. Others' submissions go to
   * /approvals (DEVOPS-only review queue) — they don't belong in either
   * user's history feed.
   *
   * Legacy rows (pre-Phase-2) have submittedById=null but a triggeredBy
   * email, so the owner filter ORs the two. Once everything is migrated this
   * fallback can come out.
   */
  async listExecutions(opts: {
    targetDbId?: string;
    status?: string;
    owner?: { id: string; email: string };
    submitterScope?: 'all' | 'others' | 'self';
  } = {}) {
    const { targetDbId, status, owner, submitterScope } = opts;

    const where: Record<string, unknown> = {
      ...(targetDbId ? { assessment: { targetDbId } } : {}),
      ...(status
        ? {
            status: status as
              | 'PENDING_APPROVAL'
              | 'QUEUED'
              | 'COMPLETED'
              | 'FAILED'
              | 'REJECTED'
              | 'CANCELLED'
              | 'RUNNING'
              | 'PENDING',
          }
        : {}),
    };

    // Apply submitter scoping. `self` (default for /executions) restricts to
    // the caller's submissions, ORed with legacy rows via email. `others` (used
    // by /approvals) excludes the caller's own submissions so DEVOPS aren't
    // self-reviewing. `all` is reserved for an admin lens we may add later.
    if (owner && submitterScope !== 'all') {
      if (submitterScope === 'others') {
        where.AND = [
          { submittedById: { not: null } },
          { submittedById: { not: owner.id } },
        ];
      } else {
        where.OR = [
          { submittedById: owner.id },
          { submittedById: null, triggeredBy: owner.email },
        ];
      }
    }

    return this.prisma.queryExecution.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        assessment: {
          select: {
            id: true,
            riskLevel: true,
            mode: true,
            targetDb: { select: { id: true, label: true, environment: true, databaseName: true } },
          },
        },
      },
    });
  }

  async getExecution(id: string) {
    const row = await this.prisma.queryExecution.findUnique({
      where: { id },
      include: {
        assessment: {
          include: {
            targetDb: { select: { id: true, label: true, environment: true, host: true, databaseName: true } },
          },
        },
      },
    });
    if (!row) throw new NotFoundException(`Execution ${id} not found.`);
    return row;
  }

  async cancelExecution(id: string) {
    const execution = await this.getExecution(id);
    if (execution.status !== 'QUEUED' && execution.status !== 'RESCHEDULED') {
      throw new BadRequestException(
        `Cannot cancel execution in status ${execution.status}. Only QUEUED or RESCHEDULED executions can be cancelled.`,
      );
    }
    return this.prisma.queryExecution.update({
      where: { id },
      data: { status: 'CANCELLED', completedAt: new Date() },
    });
  }

  // ---- internals -------------------------------------------------------

  private async loadLatestSnapshot(targetDbId: string) {
    return this.prisma.dbSchemaSnapshot.findFirst({
      where: { targetDbId, status: 'COMPLETED' },
      orderBy: { completedAt: 'desc' },
      include: { tables: { include: { columns: true, indexes: true } } },
    });
  }

  private async prepareChunkPlan(input: {
    targetDbId: string;
    riskLevel: QueryRiskLevel;
    sql: string;
    chunkSize?: number | null;
  }): Promise<QueryChunkPlan | null> {
    return this.chunkPlanner.planForExecution(input);
  }
}

function summarizeRecommendations(
  issues: Array<{ severity: string; message: string; recommendation: string }>,
): string | null {
  if (issues.length === 0) return null;
  return issues
    .slice(0, 8)
    .map((i, idx) => `${idx + 1}. [${i.severity}] ${i.recommendation}`)
    .join('\n');
}

/**
 * Replaces any tables present in `live` with the live version, and drops
 * snapshot entries for those names (so a column dropped in the DB doesn't
 * keep showing up via the stale snapshot). Tables not present in the live
 * read are left as-is from the snapshot.
 *
 * Match is case-insensitive because MySQL identifier case-sensitivity
 * depends on `lower_case_table_names`.
 */
function mergeLiveOverSnapshot(
  snapshot: InspectedTable[],
  live: InspectedTable[],
): InspectedTable[] {
  const liveByName = new Map<string, InspectedTable>();
  for (const t of live) liveByName.set(t.tableName.toLowerCase(), t);
  const merged: InspectedTable[] = [];
  for (const t of snapshot) {
    if (!liveByName.has(t.tableName.toLowerCase())) merged.push(t);
  }
  for (const t of live) merged.push(t);
  return merged;
}

// Re-build the InspectedTable shape from Prisma rows so the validator
// (which doesn't know Prisma) can consume it.
function rehydrateTables(
  tables: Array<{
    schemaName: string;
    tableName: string;
    engine: string | null;
    charset: string | null;
    collation: string | null;
    rowCount: bigint | null;
    dataSizeBytes: bigint | null;
    comment: string | null;
    columns: Array<{
      columnName: string;
      ordinalPosition: number;
      dataType: string;
      columnType: string;
      normalizedType: unknown;
      isNullable: boolean;
      columnDefault: string | null;
      charset: string | null;
      collation: string | null;
      isPrimaryKey: boolean;
      isUnique: boolean;
      extra: string | null;
      comment: string | null;
    }>;
    indexes: Array<{
      indexName: string;
      isUnique: boolean;
      isPrimary: boolean;
      indexType: string | null;
      columns: unknown;
    }>;
  }>,
): InspectedTable[] {
  return tables.map((t) => ({
    schemaName: t.schemaName,
    tableName: t.tableName,
    engine: t.engine,
    charset: t.charset,
    collation: t.collation,
    rowCount: t.rowCount !== null ? Number(t.rowCount) : null,
    dataSizeBytes: t.dataSizeBytes !== null ? Number(t.dataSizeBytes) : null,
    comment: t.comment,
    columns: t.columns.map<InspectedColumn>((c) => ({
      columnName: c.columnName,
      ordinalPosition: c.ordinalPosition,
      dataType: c.dataType,
      columnType: c.columnType,
      normalizedType: c.normalizedType as unknown as NormalizedDataType,
      isNullable: c.isNullable,
      columnDefault: c.columnDefault,
      charset: c.charset,
      collation: c.collation,
      isPrimaryKey: c.isPrimaryKey,
      isUnique: c.isUnique,
      extra: c.extra,
      comment: c.comment,
    })),
    indexes: t.indexes.map<InspectedIndex>((i) => ({
      indexName: i.indexName,
      isUnique: i.isUnique,
      isPrimary: i.isPrimary,
      indexType: i.indexType,
      columns: i.columns as unknown as InspectedIndexColumn[],
    })),
  }));
}
