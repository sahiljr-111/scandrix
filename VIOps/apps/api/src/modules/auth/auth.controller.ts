import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { AllowPendingTotp } from './decorators/allow-pending-totp.decorator';
import {
  SESSION_COOKIE_NAME,
  TOTP_CHALLENGE_COOKIE_NAME,
} from './auth.constants';
import { CurrentUser } from './decorators/current-user.decorator';
import { Public } from './decorators/public.decorator';
import { LoginDto } from './dto/login.dto';
import { TotpCodeDto } from './dto/totp.dto';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /**
   * Step 1 of login. Returns one of:
   *   - 200 { user, requiresEnrollment } + Set-Cookie: scandrix_session=...
   *   - 200 { requiresTotp: true } + Set-Cookie: scandrix_totp_challenge=...
   *   - 401 Invalid credentials
   *
   * The Set-Cookie discriminates which step the client should run next:
   * if only the challenge cookie is set, the UI redirects to /login/totp.
   */
  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  // Tight per-IP cap on credential checks. The global throttler still
  // applies but is overridden here by the 'auth' bucket (20/min/IP).
  @SkipThrottle({ default: true })
  @Throttle({ auth: { limit: 20, ttl: 60_000 } })
  async login(
    @Body() body: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.step1Login(body.email, body.password, req);
    if (result.status === 'totp_required') {
      res.cookie(TOTP_CHALLENGE_COOKIE_NAME, result.challengeToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        // Short lifetime — the user has minutes, not hours, to enter their code.
        maxAge: result.challengeExpiresIn * 1000,
        path: '/',
      });
      return { requiresTotp: true };
    }
    res.cookie(SESSION_COOKIE_NAME, result.session.token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: result.session.expiresInSeconds * 1000,
      path: '/',
    });
    return {
      user: result.session.user,
      requiresEnrollment: result.requiresEnrollment,
    };
  }

  /**
   * Step 2 of login. Reads the challenge cookie, verifies the 6-digit code,
   * issues a real session cookie. The challenge cookie is cleared on success
   * (single-use semantics — clients should not be able to retry after a
   * successful login with the same cookie).
   */
  @Public()
  @Post('login/totp')
  @HttpCode(HttpStatus.OK)
  @SkipThrottle({ default: true })
  @Throttle({ auth: { limit: 20, ttl: 60_000 } })
  async loginTotp(
    @Body() body: TotpCodeDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const cookies = (req as Request & { cookies?: Record<string, string> }).cookies ?? {};
    const challenge = cookies[TOTP_CHALLENGE_COOKIE_NAME];
    if (!challenge) {
      throw new BadRequestException(
        'No active TOTP challenge — sign in with your password first.',
      );
    }
    const session = await this.auth.verifyTotpChallenge(challenge, body.code, req);
    res.clearCookie(TOTP_CHALLENGE_COOKIE_NAME, { path: '/' });
    res.cookie(SESSION_COOKIE_NAME, session.token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: session.expiresInSeconds * 1000,
      path: '/',
    });
    return { user: session.user };
  }

  // Logout must work even mid-enrollment — otherwise a DEVOPS who can't
  // (or won't) finish setup has no way to clear their session.
  @AllowPendingTotp()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.clearCookie(TOTP_CHALLENGE_COOKIE_NAME, { path: '/' });
  }

  /**
   * Echoes back the authenticated user. The global JwtAuthGuard has already
   * validated the token and looked up the user, so this is just a typed view.
   * Used by the web app to render the topbar user menu and to detect session
   * expiry (401 means "log in again"). Allowed during enrollment so the
   * /setup-2fa page can render its shell.
   *
   * Skip the throttler entirely: this is the layout's heartbeat — it fires
   * on every page render and rate-limiting it makes the chrome flap. There
   * is no brute-force surface here (the call requires a valid JWT, which
   * the auth bucket on /auth/login already gates).
   */
  @SkipThrottle()
  @AllowPendingTotp()
  @Get('me')
  async me(@CurrentUser() user: { id: string }) {
    return this.auth.getMe(user.id);
  }

  /**
   * Start TOTP enrollment for the current user. Returns the QR code + the
   * otpauth URL. Does NOT enable TOTP — the user must POST a valid code to
   * /auth/totp/confirm to flip the flag.
   */
  @AllowPendingTotp()
  @Post('totp/setup')
  @HttpCode(HttpStatus.OK)
  async startTotpSetup(
    @CurrentUser() user: { id: string },
    @Req() req: Request,
  ) {
    return this.auth.startTotpEnrollment(user.id, req);
  }

  // Code-verification endpoints share the tight `auth` bucket (20/min/user)
  // so a leaked session can't brute-force the 10^6 TOTP space — at 20/min
  // the expected time to hit a code is ~833 hours, well past the secret's
  // useful lifetime.
  @AllowPendingTotp()
  @Post('totp/confirm')
  @HttpCode(HttpStatus.OK)
  @SkipThrottle({ default: true })
  @Throttle({ auth: { limit: 20, ttl: 60_000 } })
  async confirmTotpSetup(
    @CurrentUser() user: { id: string },
    @Body() body: TotpCodeDto,
    @Req() req: Request,
  ) {
    return this.auth.confirmTotpEnrollment(user.id, body.code, req);
  }

  @Post('totp/disable')
  @HttpCode(HttpStatus.OK)
  @SkipThrottle({ default: true })
  @Throttle({ auth: { limit: 20, ttl: 60_000 } })
  async disableTotp(
    @CurrentUser() user: { id: string },
    @Body() body: TotpCodeDto,
    @Req() req: Request,
  ) {
    return this.auth.disableTotp(user.id, body.code, req);
  }
}
