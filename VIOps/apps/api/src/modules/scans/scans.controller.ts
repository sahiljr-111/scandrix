import {
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RepoAccessService } from '../auth/repo-access.service';
import { CreateScanDto } from './dto/create-scan.dto';
import {
  toModelResponse,
  toScanResponse,
  toServiceResponse,
} from './dto/scan-response.dto';
import { ScansService } from './scans.service';

@Controller('scans')
export class ScansController {
  constructor(
    private readonly scans: ScansService,
    private readonly access: RepoAccessService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  async create(@Body() body: CreateScanDto, @CurrentUser() user: CurrentUserType) {
    // Anyone (NORMAL or DEVOPS) can scan a repo they're allowed to see.
    await this.access.authorize(user, body.repositoryId);
    const scan = await this.scans.create(body);
    return toScanResponse(scan);
  }

  @Get()
  async list(
    @CurrentUser() user: CurrentUserType,
    @Query('repositoryId') repositoryId?: string,
  ) {
    if (repositoryId) {
      // Explicit single-repo filter — assert visibility on that repo, then list.
      await this.access.authorize(user, repositoryId);
      const rows = await this.scans.list(repositoryId);
      return { items: rows.map(toScanResponse), total: rows.length };
    }
    // No repo filter → return scans for every repo the user can see.
    const allowedIds = await this.access.assignedRepoIds(user);
    const rows = await this.scans.listForRepos(allowedIds);
    return { items: rows.map(toScanResponse), total: rows.length };
  }

  @Get(':id')
  async findOne(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: CurrentUserType,
  ) {
    const scan = await this.scans.findDetail(id);
    await this.access.authorize(user, scan.repositoryId);
    const isPipelineCompleted = await this.scans.checkPipelineCompleted(id, scan.status);
    return {
      ...toScanResponse(scan),
      isPipelineCompleted,
      services: scan.services.map((svc) => ({
        ...toServiceResponse(svc),
        models: svc.models.map(toModelResponse),
      })),
    };
  }

  @Get(':id/logs')
  async logs(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query('limit', new DefaultValuePipe(200), ParseIntPipe) limit: number,
    @CurrentUser() user: CurrentUserType,
  ) {
    const scan = await this.scans.findById(id);
    await this.access.authorize(user, scan.repositoryId);
    const items = await this.scans.tailLogs(id, Math.min(limit, 1000));
    return { items };
  }

  // Scan deletion is an admin housekeeping action — DEVOPS only.
  @Roles('DEVOPS')
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id', new ParseUUIDPipe()) id: string) {
    await this.scans.delete(id);
  }
}
