import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import type { Request } from 'express';
import { loadConfig } from '@scandrix/config';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { SESSION_COOKIE_NAME } from '../auth.constants';
import type { CurrentUser } from '../decorators/current-user.decorator';

interface JwtPayload {
  sub: string;
  email: string;
  role: 'NORMAL' | 'DEVOPS';
}

/**
 * Extracts a JWT from the `scandrix_session` httpOnly cookie, verifies its
 * signature, then re-validates the user against the database on every
 * request. The DB lookup is cheap (one indexed PK fetch) and gives us
 * three things JWT-alone can't:
 *   1. Immediate effect when an admin toggles `isActive = false`.
 *   2. Role changes (DEVOPS ↔ NORMAL via CLI) take effect on the next request,
 *      not at the next token rotation.
 *   3. Deleted users can't continue using a still-valid token.
 *
 * If we ever feel the per-request DB hit, we can swap to a short-TTL JWT
 * with a denylist. For an internal tool with <20 users, the lookup is free.
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(private readonly prisma: PrismaService) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        (req: Request) =>
          (req as Request & { cookies?: Record<string, string> }).cookies?.[
            SESSION_COOKIE_NAME
          ] ?? null,
      ]),
      ignoreExpiration: false,
      secretOrKey: loadConfig().SESSION_JWT_SECRET,
    });
  }

  async validate(payload: JwtPayload): Promise<CurrentUser> {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        email: true,
        role: true,
        isActive: true,
        totpEnabled: true,
      },
    });
    if (!user || !user.isActive) {
      throw new UnauthorizedException('Session no longer valid.');
    }
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      totpEnabled: user.totpEnabled,
    };
  }
}
