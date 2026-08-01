import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import type { DbEnvironment, RdsResourceType, TargetDatabase } from '@scandrix/db';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RepoAccessService } from '../auth/repo-access.service';
import { AuditService } from '../audit/audit.service';
import { CreateDatabaseDto, UpdateDatabaseDto } from './dto/onboard-target-db.dto';
import { TestConnectionDto } from './dto/test-connection.dto';
import { TargetDatabasesService } from './target-databases.service';

interface DatabaseResponse {
  id: string;
  label: string;
  environment: DbEnvironment;
  host: string;
  port: number;
  username: string;
  databaseName: string;
  passwordRef: string;
  notes: string | null;
  awsRegion: string | null;
  rdsResourceType: RdsResourceType | null;
  rdsDbInstanceIdentifier: string | null;
  rdsDbClusterIdentifier: string | null;
  rdsInstanceIdentifierForHealth: string | null;
  lastInspectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function toResponse(row: TargetDatabase): DatabaseResponse {
  return {
    id: row.id,
    label: row.label,
    environment: row.environment,
    host: row.host,
    port: row.port,
    username: row.username,
    databaseName: row.databaseName,
    // Never expose the raw credential reference.
    passwordRef: '[REDACTED]',
    notes: row.notes,
    awsRegion: row.awsRegion,
    rdsResourceType: row.rdsResourceType,
    rdsDbInstanceIdentifier: row.rdsDbInstanceIdentifier,
    rdsDbClusterIdentifier: row.rdsDbClusterIdentifier,
    rdsInstanceIdentifierForHealth: row.rdsInstanceIdentifierForHealth,
    lastInspectedAt: row.lastInspectedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Global database-connection registry — the sidebar "Databases" section. */
@Controller('databases')
export class DatabasesController {
  constructor(
    private readonly service: TargetDatabasesService,
    private readonly access: RepoAccessService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async list(
    @CurrentUser() user: CurrentUserType,
    @Query('environment') environment?: DbEnvironment,
  ) {
    // NORMAL users see only DBs attached to their assigned repos. The picker
    // in Query Analyzer goes through the same scoped result.
    const allowedRepoIds = await this.access.assignedRepoIds(user);
    const items = await this.service.list(environment, allowedRepoIds ?? undefined);
    return { items: items.map(toResponse), total: items.length };
  }

  @Get(':id')
  async findOne(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: CurrentUserType,
  ) {
    await this.assertDbVisible(user, id);
    return toResponse(await this.service.findById(id));
  }

  // All write paths are DEVOPS-only. CRUD + test + inspect all pivot through
  // stored credentials and must never be reachable by a normal user, even
  // indirectly. This is the rule the security review flagged hardest.
  @Roles('DEVOPS')
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body() body: CreateDatabaseDto,
    @CurrentUser() actor: CurrentUserType,
    @Req() req: Request,
  ) {
    const row = await this.service.create(body);
    void this.audit.record({
      action: 'DB_CREATED',
      actorId: actor.id,
      actorEmail: actor.email,
      subjectType: 'DATABASE',
      subjectId: row.id,
      payload: { label: row.label, environment: row.environment, host: row.host },
      req,
    });
    return toResponse(row);
  }

  @Roles('DEVOPS')
  @Patch(':id')
  async update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: UpdateDatabaseDto,
    @CurrentUser() actor: CurrentUserType,
    @Req() req: Request,
  ) {
    const row = await this.service.update(id, body);
    void this.audit.record({
      action: 'DB_UPDATED',
      actorId: actor.id,
      actorEmail: actor.email,
      subjectType: 'DATABASE',
      subjectId: row.id,
      payload: { label: row.label, fieldsChanged: Object.keys(body) },
      req,
    });
    return toResponse(row);
  }

  @Roles('DEVOPS')
  @Post('test-connection')
  @HttpCode(HttpStatus.OK)
  async test(@Body() body: TestConnectionDto) {
    return this.service.testConnection(body);
  }

  /** Re-fetch schema for this connection (manual "refresh schema" button). */
  @Roles('DEVOPS')
  @Post(':id/inspect')
  @HttpCode(HttpStatus.ACCEPTED)
  async triggerInspect(@Param('id', new ParseUUIDPipe()) id: string) {
    const snap = await this.service.triggerInspection(id, null);
    return { snapshotId: snap.id, status: snap.status };
  }

  @Roles('DEVOPS')
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: CurrentUserType,
    @Req() req: Request,
  ) {
    const before = await this.service.findById(id);
    await this.service.remove(id);
    void this.audit.record({
      action: 'DB_DELETED',
      actorId: actor.id,
      actorEmail: actor.email,
      subjectType: 'DATABASE',
      subjectId: id,
      payload: { label: before.label, environment: before.environment },
      req,
    });
  }

  /**
   * Single-DB visibility check used by GET /databases/:id and below. DEVOPS
   * always passes. NORMAL users pass when the DB is attached to at least
   * one of their assigned repos.
   */
  private async assertDbVisible(user: CurrentUserType, databaseId: string) {
    if (user.role === 'DEVOPS') return;
    const allowed = await this.service.isAttachedToAssignedRepo(user.id, databaseId);
    if (!allowed) {
      // 404-shaped to avoid leaking existence of unrelated DBs. We use
      // NotFoundException (not plain Error) so Nest maps to a clean 404
      // — a plain throw becomes a 500 INTERNAL_SERVER_ERROR that would
      // trip every alerting rule.
      throw new NotFoundException('Database not found or access denied.');
    }
  }
}

/** Repository ↔ database attachment (many-to-many). */
@Controller('repositories/:repositoryId/databases')
export class RepositoryDatabasesController {
  constructor(
    private readonly service: TargetDatabasesService,
    private readonly access: RepoAccessService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async list(
    @Param('repositoryId', new ParseUUIDPipe()) repositoryId: string,
    @CurrentUser() user: CurrentUserType,
  ) {
    await this.access.authorize(user, repositoryId);
    const items = await this.service.listForRepository(repositoryId);
    return { items: items.map(toResponse), total: items.length };
  }

  @Roles('DEVOPS')
  @Post(':databaseId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async attach(
    @Param('repositoryId', new ParseUUIDPipe()) repositoryId: string,
    @Param('databaseId', new ParseUUIDPipe()) databaseId: string,
    @CurrentUser() actor: CurrentUserType,
    @Req() req: Request,
  ) {
    await this.service.attach(repositoryId, databaseId);
    void this.audit.record({
      action: 'DB_ATTACHED',
      actorId: actor.id,
      actorEmail: actor.email,
      subjectType: 'DATABASE',
      subjectId: databaseId,
      payload: { repositoryId },
      req,
    });
  }

  @Roles('DEVOPS')
  @Delete(':databaseId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async detach(
    @Param('repositoryId', new ParseUUIDPipe()) repositoryId: string,
    @Param('databaseId', new ParseUUIDPipe()) databaseId: string,
    @CurrentUser() actor: CurrentUserType,
    @Req() req: Request,
  ) {
    await this.service.detach(repositoryId, databaseId);
    void this.audit.record({
      action: 'DB_DETACHED',
      actorId: actor.id,
      actorEmail: actor.email,
      subjectType: 'DATABASE',
      subjectId: databaseId,
      payload: { repositoryId },
      req,
    });
  }
}
