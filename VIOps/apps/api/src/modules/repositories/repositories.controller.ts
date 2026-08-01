import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RepoAccessService } from '../auth/repo-access.service';
import { AuditService } from '../audit/audit.service';
import { OnboardRepositoryDto } from './dto/onboard-repository.dto';
import { toRepositoryResponse } from './dto/repository-response.dto';
import { RepositoriesService } from './repositories.service';

@Controller('repositories')
export class RepositoriesController {
  constructor(
    private readonly repos: RepositoriesService,
    private readonly access: RepoAccessService,
    private readonly audit: AuditService,
  ) {}

  @Roles('DEVOPS')
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async onboard(
    @Body() body: OnboardRepositoryDto,
    @CurrentUser() actor: CurrentUserType,
    @Req() req: Request,
  ) {
    const repo = await this.repos.onboard(body);
    void this.audit.record({
      action: 'REPO_CREATED',
      actorId: actor.id,
      actorEmail: actor.email,
      subjectType: 'REPO',
      subjectId: repo.id,
      payload: { fullName: repo.fullName },
      req,
    });
    return toRepositoryResponse(repo);
  }

  @Get()
  async list(@CurrentUser() user: CurrentUserType) {
    // NORMAL users see only their assigned repos. DEVOPS sees everything.
    const allowedIds = await this.access.assignedRepoIds(user);
    const rows = await this.repos.list(allowedIds ?? undefined);
    return { items: rows.map(toRepositoryResponse), total: rows.length };
  }

  @Get(':id')
  async findOne(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: CurrentUserType,
  ) {
    await this.access.authorize(user, id);
    return toRepositoryResponse(await this.repos.findById(id));
  }

  /** Live-fetch remote branches from origin — powers the scan-time dropdown. */
  @Get(':id/branches')
  async listBranches(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: CurrentUserType,
  ) {
    await this.access.authorize(user, id);
    const items = await this.repos.listBranches(id);
    return { items, total: items.length };
  }

  @Roles('DEVOPS')
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: CurrentUserType,
    @Req() req: Request,
  ) {
    const existing = await this.repos.findById(id);
    await this.repos.remove(id);
    void this.audit.record({
      action: 'REPO_DELETED',
      actorId: actor.id,
      actorEmail: actor.email,
      subjectType: 'REPO',
      subjectId: id,
      payload: { fullName: existing.fullName },
      req,
    });
  }
}
