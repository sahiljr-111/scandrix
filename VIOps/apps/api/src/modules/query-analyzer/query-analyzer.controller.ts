import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RepoAccessService } from '../auth/repo-access.service';
import { AuditService } from '../audit/audit.service';
import {
  AnalyzeQueryDto,
  ApproveExecutionDto,
  ExecuteAssessmentDto,
  RejectExecutionDto,
} from './dto/analyze-query.dto';
import { QueryAnalyzerService } from './query-analyzer.service';
import { ScheduleSlotService } from './schedule-slot.service';

@Controller('query-analyzer')
export class QueryAnalyzerController {
  constructor(
    private readonly service: QueryAnalyzerService,
    private readonly prisma: PrismaService,
    private readonly access: RepoAccessService,
    private readonly audit: AuditService,
    private readonly scheduleSlot: ScheduleSlotService,
  ) {}

  /**
   * Lists databases for the analyzer's DB picker. NORMAL users see only DBs
   * attached to one of their assigned repos — same rule as the global
   * Databases section (registry list endpoint).
   */
  @Get('target-databases')
  async listAllTargets(@CurrentUser() user: CurrentUserType) {
    const allowedRepoIds = await this.access.assignedRepoIds(user);
    const rows = await this.prisma.targetDatabase.findMany({
      where:
        allowedRepoIds === null
          ? undefined
          : allowedRepoIds.length === 0
            ? { id: 'never-matches' } // explicit zero rows for unassigned users
            : { repositories: { some: { repositoryId: { in: allowedRepoIds } } } },
      orderBy: [{ environment: 'asc' }, { label: 'asc' }],
      include: {
        snapshots: {
          where: { status: 'COMPLETED' },
          orderBy: { completedAt: 'desc' },
          take: 1,
          select: { id: true, completedAt: true, tableCount: true, columnCount: true },
        },
      },
    });
    return {
      items: rows.map((td) => ({
        id: td.id,
        label: td.label,
        environment: td.environment,
        host: td.host,
        databaseName: td.databaseName,
        latestSnapshot: td.snapshots[0]
          ? {
              id: td.snapshots[0].id,
              completedAt: td.snapshots[0].completedAt?.toISOString() ?? null,
              tableCount: td.snapshots[0].tableCount,
              columnCount: td.snapshots[0].columnCount,
            }
          : null,
      })),
      total: rows.length,
    };
  }

  /**
   * Suggests the next free 1-hour scheduling slot on a target DB and lists
   * the currently-occupied slots. Powers the datetime-picker pre-fill on the
   * Query Analyzer submission form so the developer sees a sensible default
   * the moment HIGH/MEDIUM/CRITICAL risk is detected.
   *
   * Access mirrors the analyzer's DB picker: NORMAL users must be assigned
   * to a repo that uses this DB; DEVOPS sees everything.
   */
  @Get('target-databases/:id/next-slot')
  async nextScheduleSlot(
    @Param('id', new ParseUUIDPipe()) targetDbId: string,
    @CurrentUser() user: CurrentUserType,
  ) {
    await this.assertTargetDbVisible(user, targetDbId);
    const [suggestedAt, occupied] = await Promise.all([
      this.scheduleSlot.suggestNextSlot(targetDbId),
      this.scheduleSlot.listOccupiedSlots(targetDbId),
    ]);
    return { suggestedAt: suggestedAt.toISOString(), occupied };
  }

  @Post('analyze')
  @HttpCode(HttpStatus.CREATED)
  async analyze(@Body() body: AnalyzeQueryDto, @CurrentUser() user: CurrentUserType) {
    await this.assertTargetDbVisible(user, body.targetDbId);
    const row = await this.service.analyze(body, user);
    return formatAssessment(row);
  }

  @Get('assessments')
  async listAssessments(
    @CurrentUser() user: CurrentUserType,
    @Query('targetDbId') targetDbId?: string,
  ) {
    // NORMAL users see only their own assessments. DEVOPS sees everything.
    const items = await this.service.listAssessments(
      targetDbId,
      user.role === 'NORMAL' ? user.email : undefined,
    );
    return {
      items: items.map((a) => ({
        id: a.id,
        targetDbId: a.targetDbId,
        targetDb: a.targetDb,
        mode: a.mode,
        riskLevel: a.riskLevel,
        safetyScore: a.safetyScore,
        intent: a.intent,
        generatedSql: truncate(a.generatedSql, 200),
        createdAt: a.createdAt.toISOString(),
      })),
      total: items.length,
    };
  }

  @Get('assessments/:id')
  async getAssessment(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: CurrentUserType,
  ) {
    const row = await this.service.getAssessment(id);
    if (user.role === 'NORMAL' && row.createdBy !== user.email) {
      // 404-shaped to avoid leaking existence.
      throw new (await import('@nestjs/common')).NotFoundException(`Assessment ${id} not found.`);
    }
    return formatAssessment(row);
  }

  /**
   * DEVOPS direct-execute path. NORMAL users get 403 — they go through
   * submit-for-review below. This is the Phase 1 safety choke point we
   * gated last milestone; the role decorator stays.
   */
  // Direct-execute carries a step-up TOTP code for HIGH/CRITICAL — same
  // brute-force exposure as /auth/totp/confirm. Use the tight auth bucket.
  @Roles('DEVOPS')
  @Post('assessments/:id/execute')
  @HttpCode(HttpStatus.ACCEPTED)
  @SkipThrottle({ default: true })
  @Throttle({ auth: { limit: 20, ttl: 60_000 } })
  async execute(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ExecuteAssessmentDto,
    @CurrentUser() user: CurrentUserType,
    @Req() req: Request,
  ) {
    const execution = await this.service.schedule(id, body, user);
    const stepUpTotpUsed = (execution as { stepUpTotpUsed?: boolean }).stepUpTotpUsed === true;
    const stagingSchedulerBypass =
      (execution as { stagingSchedulerBypass?: boolean }).stagingSchedulerBypass === true;
    // The schedule path already enqueues — record EXECUTION_APPROVED here
    // (DEVOPS self-approve via direct-execute) so the audit log carries the
    // step-up flag the same way the dedicated approve endpoint does.
    void this.audit.record({
      action: 'EXECUTION_APPROVED',
      actorId: user.id,
      actorEmail: user.email,
      subjectType: 'EXECUTION',
      subjectId: execution.id,
      payload: {
        scheduledAt: execution.scheduledAt,
        status: execution.status,
        direct: true,
        stepUpTotpUsed,
        stagingSchedulerBypass,
        schedulerBypassReason: stagingSchedulerBypass ? 'TARGET_DB_STAGING' : null,
      },
      req,
    });
    return formatExecution(execution);
  }

  /** Phase 2 — NORMAL user submits an assessment for DEVOPS approval. */
  @Post('assessments/:id/submit-for-review')
  @HttpCode(HttpStatus.ACCEPTED)
  async submitForReview(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ExecuteAssessmentDto,
    @CurrentUser() user: CurrentUserType,
    @Req() req: Request,
  ) {
    const execution = await this.service.submitForReview(id, body, user);
    const stagingSchedulerBypass =
      (execution as { stagingSchedulerBypass?: boolean }).stagingSchedulerBypass === true;
    void this.audit.record({
      action: 'EXECUTION_SUBMITTED',
      actorId: user.id,
      actorEmail: user.email,
      subjectType: 'EXECUTION',
      subjectId: execution.id,
      payload: {
        assessmentId: id,
        scheduledAt: execution.scheduledAt,
        stagingSchedulerBypass,
        schedulerBypassReason: stagingSchedulerBypass ? 'TARGET_DB_STAGING' : null,
      },
      req,
    });
    return formatExecution(execution);
  }

  /** Phase 2 — DEVOPS approves a PENDING_APPROVAL execution. */
  @Roles('DEVOPS')
  @Post('executions/:id/approve')
  @HttpCode(HttpStatus.OK)
  @SkipThrottle({ default: true })
  @Throttle({ auth: { limit: 20, ttl: 60_000 } })
  async approveExecution(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ApproveExecutionDto = {},
    @CurrentUser() user: CurrentUserType,
    @Req() req: Request,
  ) {
    const execution = await this.service.approveExecution(
      id,
      user,
      body.scheduledAt,
      body.stepUpTotpCode,
      body.chunkSize,
    );
    // The service returns the row with an extra `stepUpTotpUsed` flag we
    // attached after enqueue — capture it in the audit trail so a future
    // compliance review can prove a second factor was used for HIGH/CRITICAL.
    const stepUpTotpUsed = (execution as { stepUpTotpUsed?: boolean }).stepUpTotpUsed === true;
    const stagingSchedulerBypass =
      (execution as { stagingSchedulerBypass?: boolean }).stagingSchedulerBypass === true;
    void this.audit.record({
      action: 'EXECUTION_APPROVED',
      actorId: user.id,
      actorEmail: user.email,
      subjectType: 'EXECUTION',
      subjectId: execution.id,
      payload: {
        scheduledAt: execution.scheduledAt,
        status: execution.status,
        stepUpTotpUsed,
        stagingSchedulerBypass,
        schedulerBypassReason: stagingSchedulerBypass ? 'TARGET_DB_STAGING' : null,
      },
      req,
    });
    return formatExecution(execution);
  }

  /** Phase 2 — DEVOPS rejects a PENDING_APPROVAL execution with a reason. */
  @Roles('DEVOPS')
  @Post('executions/:id/reject')
  @HttpCode(HttpStatus.OK)
  async rejectExecution(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: RejectExecutionDto,
    @CurrentUser() user: CurrentUserType,
    @Req() req: Request,
  ) {
    const execution = await this.service.rejectExecution(id, user, body.reason);
    void this.audit.record({
      action: 'EXECUTION_REJECTED',
      actorId: user.id,
      actorEmail: user.email,
      subjectType: 'EXECUTION',
      subjectId: execution.id,
      payload: { reason: body.reason },
      req,
    });
    return formatExecution(execution);
  }

  /**
   * The user's own execution history. Both roles see only what they
   * personally submitted — DEVOPS reviewing someone else's submission goes
   * through /approvals, not here. `?scope=others` is the dedicated lens used
   * by /approvals: DEVOPS sees executions submitted by other people.
   *
   * The detail endpoint below stays permissive for DEVOPS so the approval
   * detail page (linked from /approvals) keeps working when a reviewer
   * clicks into someone else's submission.
   */
  @Get('executions')
  async listExecutions(
    @CurrentUser() user: CurrentUserType,
    @Query('targetDbId') targetDbId?: string,
    @Query('status') status?: string,
    @Query('scope') scope?: 'self' | 'others',
  ) {
    if (scope === 'others' && user.role !== 'DEVOPS') {
      throw new (await import('@nestjs/common')).ForbiddenException(
        'Only DEVOPS can list other users\' submissions.',
      );
    }
    const items = await this.service.listExecutions({
      targetDbId,
      status,
      owner: { id: user.id, email: user.email },
      submitterScope: scope === 'others' ? 'others' : 'self',
    });
    return {
      items: items.map((e) => ({
        id: e.id,
        status: e.status,
        scheduledAt: e.scheduledAt?.toISOString() ?? null,
        startedAt: e.startedAt?.toISOString() ?? null,
        completedAt: e.completedAt?.toISOString() ?? null,
        checkpointData: formatCheckpoint(e.checkpointData),
        batchSize: e.batchSize,
        attemptCount: e.attemptCount,
        maxExecutionDurationMs: e.maxExecutionDurationMs,
        windowEndsAt: e.windowEndsAt?.toISOString() ?? null,
        nextEligibleAt: e.nextEligibleAt?.toISOString() ?? null,
        pausedAt: e.pausedAt?.toISOString() ?? null,
        rescheduledAt: e.rescheduledAt?.toISOString() ?? null,
        pausedReason: e.pausedReason,
        lastMetricsSnapshot: e.lastMetricsSnapshot as Record<string, unknown> | null,
        chunkingRequired: e.chunkingRequired,
        chunkPlan: e.chunkPlan as Record<string, unknown> | null,
        lastCompletedCursor: e.lastCompletedCursor,
        chunksCompleted: e.chunksCompleted,
        totalExecutionSeconds: e.totalExecutionSeconds,
        retryCount: e.retryCount,
        lastPauseReason: e.lastPauseReason,
        durationMs: e.durationMs,
        affectedRows: e.affectedRows,
        errorMessage: e.errorMessage,
        approvalNote: e.approvalNote,
        rejectionReason: e.rejectionReason,
        triggeredBy: e.triggeredBy,
        sqlExecuted: truncate(e.sqlExecuted, 200),
        assessment: e.assessment,
      })),
      total: items.length,
    };
  }

  @Get('executions/:id')
  async getExecution(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: CurrentUserType,
  ) {
    const row = await this.service.getExecution(id);
    if (user.role === 'NORMAL' && row.triggeredBy !== user.email) {
      throw new (await import('@nestjs/common')).NotFoundException(`Execution ${id} not found.`);
    }
    return formatExecution(row);
  }

  @Post('executions/:id/cancel')
  @HttpCode(HttpStatus.OK)
  async cancelExecution(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: CurrentUserType,
  ) {
    const existing = await this.service.getExecution(id);
    // NORMAL users can cancel only their own submissions; DEVOPS cancels any.
    if (user.role === 'NORMAL' && existing.triggeredBy !== user.email) {
      throw new (await import('@nestjs/common')).ForbiddenException(
        'You can only cancel your own executions.',
      );
    }
    const row = await this.service.cancelExecution(id);
    return formatExecution(row);
  }

  /**
   * Tiny helper to confirm a NORMAL user can target this DB. The DB must be
   * attached to at least one repo they're assigned to.
   */
  private async assertTargetDbVisible(user: CurrentUserType, targetDbId: string) {
    if (user.role === 'DEVOPS') return;
    // Phase 4 multi-assign: walk through the join table to see if ANY repo
    // the user is assigned to has this database attached.
    const join = await this.prisma.repositoryDatabase.findFirst({
      where: {
        targetDatabaseId: targetDbId,
        repository: { assignments: { some: { userId: user.id } } },
      },
      select: { repositoryId: true },
    });
    if (!join) {
      throw new (await import('@nestjs/common')).ForbiddenException(
        'You are not assigned to any repository that uses this database.',
      );
    }
  }
}

// Function bodies use `'targetDb' in row` / `'executions' in row` runtime
// checks to handle either the fully-included `getAssessment()` shape or the
// lighter `analyze()` shape. We mirror that on the type by making the include-
// only fields optional, so callers don't need to .map() over executions when
// the path produced just an assessment+issues.
type AssessmentForFormat = Omit<
  Awaited<ReturnType<QueryAnalyzerService['getAssessment']>>,
  'targetDb' | 'executions'
> & {
  targetDb?: Awaited<ReturnType<QueryAnalyzerService['getAssessment']>>['targetDb'];
  executions?: Awaited<ReturnType<QueryAnalyzerService['getAssessment']>>['executions'];
};

function formatAssessment(row: AssessmentForFormat) {
  return {
    id: row.id,
    targetDbId: row.targetDbId,
    targetDb: 'targetDb' in row ? row.targetDb : undefined,
    snapshotId: row.snapshotId,
    mode: row.mode,
    userInput: row.userInput,
    intent: row.intent,
    generatedSql: row.generatedSql,
    optimizedSql: row.optimizedSql,
    rollbackSql: row.rollbackSql,
    riskLevel: row.riskLevel,
    safetyScore: row.safetyScore,
    recommendations: row.recommendations,
    estimatedImpact: row.estimatedImpact,
    executionRecommendation: row.executionRecommendation,
    suggestedWindow: row.suggestedWindow,
    monitoringNotes: row.monitoringNotes,
    aiProvider: row.aiProvider,
    aiModel: row.aiModel,
    errorMessage: row.errorMessage,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    issues: (row.issues ?? []).map((i) => ({
      id: i.id,
      severity: i.severity,
      category: i.category,
      tableName: i.tableName,
      columnName: i.columnName,
      message: i.message,
      recommendation: i.recommendation,
      details: i.details,
    })),
    executions: row.executions
      ? row.executions.map((e) => ({
          id: e.id,
          status: e.status,
          scheduledAt: e.scheduledAt?.toISOString() ?? null,
          startedAt: e.startedAt?.toISOString() ?? null,
          completedAt: e.completedAt?.toISOString() ?? null,
          durationMs: e.durationMs,
          affectedRows: e.affectedRows,
          errorMessage: e.errorMessage,
          createdAt: e.createdAt.toISOString(),
        }))
      : undefined,
  };
}

// Mirrors the assessment treatment: the function body checks for the
// included `assessment` at runtime, so we just make it optional on the type.
// schedule()/approveExecution()/rejectExecution() return the bare
// QueryExecution row; getExecution() returns it with the assessment included.
type ExecutionForFormat = Omit<
  Awaited<ReturnType<QueryAnalyzerService['getExecution']>>,
  'assessment'
> & {
  assessment?: Awaited<ReturnType<QueryAnalyzerService['getExecution']>>['assessment'];
};

function formatExecution(row: ExecutionForFormat) {
  const base = {
    id: row.id,
    assessmentId: row.assessmentId,
    status: row.status,
    sqlExecuted: row.sqlExecuted,
    scheduledAt: row.scheduledAt?.toISOString() ?? null,
    startedAt: row.startedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    checkpointData: formatCheckpoint(row.checkpointData),
    batchSize: row.batchSize,
    attemptCount: row.attemptCount,
    maxExecutionDurationMs: row.maxExecutionDurationMs,
    windowEndsAt: row.windowEndsAt?.toISOString() ?? null,
    nextEligibleAt: row.nextEligibleAt?.toISOString() ?? null,
    pausedAt: row.pausedAt?.toISOString() ?? null,
    rescheduledAt: row.rescheduledAt?.toISOString() ?? null,
    pausedReason: row.pausedReason,
    lastMetricsSnapshot: row.lastMetricsSnapshot as Record<string, unknown> | null,
    chunkingRequired: row.chunkingRequired,
    chunkPlan: row.chunkPlan as Record<string, unknown> | null,
    lastCompletedCursor: row.lastCompletedCursor,
    chunksCompleted: row.chunksCompleted,
    totalExecutionSeconds: row.totalExecutionSeconds,
    retryCount: row.retryCount,
    lastPauseReason: row.lastPauseReason,
    durationMs: row.durationMs,
    affectedRows: row.affectedRows,
    errorMessage: row.errorMessage,
    executionLog: row.executionLog,
    triggeredBy: row.triggeredBy,
    approvalNote: row.approvalNote,
    rejectionReason: row.rejectionReason,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
  return row.assessment
    ? {
        ...base,
        assessment: {
          id: row.assessment.id,
          riskLevel: row.assessment.riskLevel,
          safetyScore: row.assessment.safetyScore,
          targetDb: row.assessment.targetDb,
        },
      }
    : base;
}

function truncate(s: string, n: number): string {
  if (s.length <= n) return s;
  return `${s.substring(0, n - 1)}…`;
}

function formatCheckpoint(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  return value as Record<string, unknown>;
}
