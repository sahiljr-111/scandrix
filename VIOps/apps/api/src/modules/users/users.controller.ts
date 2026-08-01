import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/decorators/current-user.decorator';
import { AuthService } from '../auth/auth.service';
import {
  AssignRepoDto,
  ChangeRoleDto,
  CreateUserDto,
  ResetPasswordDto,
  UpdateUserDto,
} from './dto/users.dto';
import { UsersService } from './users.service';

/**
 * DEVOPS-only user management. Mirrors the CLI surface so the same audit
 * trail is produced regardless of which path was used. There is no GET-by-self
 * endpoint here — that's /auth/me.
 *
 * Each handler injects the current user + Request so the underlying service
 * can attribute the audit record to the right actor and capture IP/UA.
 */
@Controller('users')
@Roles('DEVOPS')
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly auth: AuthService,
  ) {}

  @Get()
  async list() {
    const items = await this.users.list();
    return { items, total: items.length };
  }

  @Get(':id')
  async findOne(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.users.findOne(id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body() body: CreateUserDto,
    @CurrentUser() actor: CurrentUserType,
    @Req() req: Request,
  ) {
    return this.users.create(body, {
      actorId: actor.id,
      actorEmail: actor.email,
      req,
    });
  }

  @Patch(':id')
  async update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: UpdateUserDto,
    @CurrentUser() actor: CurrentUserType,
    @Req() req: Request,
  ) {
    return this.users.update(id, body, {
      actorId: actor.id,
      actorEmail: actor.email,
      req,
    });
  }

  @Post(':id/role')
  @HttpCode(HttpStatus.OK)
  async changeRole(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ChangeRoleDto,
    @CurrentUser() actor: CurrentUserType,
    @Req() req: Request,
  ) {
    return this.users.changeRole(id, body.role, {
      actorId: actor.id,
      actorEmail: actor.email,
      req,
    });
  }

  @Post(':id/reset-password')
  @HttpCode(HttpStatus.OK)
  async resetPassword(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ResetPasswordDto,
    @CurrentUser() actor: CurrentUserType,
    @Req() req: Request,
  ) {
    return this.users.resetPassword(id, body.password, {
      actorId: actor.id,
      actorEmail: actor.email,
      req,
    });
  }

  /**
   * Admin TOTP reset — different DEVOPS clearing someone else's TOTP after a
   * lost device. Delegates to AuthService so the audit record carries the
   * TOTP_RESET_BY_ADMIN action consistently with the auth surface.
   */
  @Post(':id/totp-reset')
  @HttpCode(HttpStatus.OK)
  async resetTotp(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: CurrentUserType,
    @Req() req: Request,
  ) {
    await this.auth.adminResetTotp(actor.id, id, req);
    return { ok: true };
  }

  @Post(':id/assignments')
  @HttpCode(HttpStatus.OK)
  async assignRepo(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: AssignRepoDto,
    @CurrentUser() actor: CurrentUserType,
    @Req() req: Request,
  ) {
    return this.users.assignRepo(id, body.repoRef, {
      actorId: actor.id,
      actorEmail: actor.email,
      req,
    });
  }

  /**
   * Removes a single (user, repo) assignment. Phase 4 multi-assign: the
   * legacy `DELETE /users/assignments/:repoRef` cleared the only owner; with
   * multiple assignees per repo, we must say WHICH one to remove, hence the
   * userId path param.
   */
  @Delete(':id/assignments/:repoRef')
  @HttpCode(HttpStatus.OK)
  async unassignRepo(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('repoRef') repoRef: string,
    @CurrentUser() actor: CurrentUserType,
    @Req() req: Request,
  ) {
    return this.users.unassignRepo(repoRef, id, {
      actorId: actor.id,
      actorEmail: actor.email,
      req,
    });
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async deactivate(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: CurrentUserType,
    @Req() req: Request,
  ) {
    // Soft delete only — the row stays for audit attribution.
    return this.users.update(
      id,
      { isActive: false },
      { actorId: actor.id, actorEmail: actor.email, req },
    );
  }
}
