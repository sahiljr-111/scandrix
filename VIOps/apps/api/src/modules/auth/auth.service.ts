import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { loadConfig } from '@scandrix/config';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import {
  TOTP_CHALLENGE_KIND,
  TOTP_CHALLENGE_TTL_SECONDS,
} from './auth.constants';
import { TotpService } from './totp.service';
import type { Request } from 'express';

export interface AuthenticatedSession {
  token: string;
  expiresInSeconds: number;
  user: {
    id: string;
    email: string;
    role: 'NORMAL' | 'DEVOPS';
    displayName: string | null;
    totpEnabled: boolean;
  };
}

/**
 * Result of POST /auth/login. One of:
 *   - `status: 'ok'`        → password verified and (if applicable) TOTP not
 *                              required (NORMAL user without TOTP, or DEVOPS
 *                              who haven't enrolled yet — the latter case
 *                              also carries `requiresEnrollment: true` so the
 *                              UI immediately redirects to /setup-2fa).
 *   - `status: 'totp_required'` → password verified, user has TOTP enabled,
 *                                  a short-lived challenge JWT was issued via
 *                                  the `scandrix_totp_challenge` cookie. Caller
 *                                  must POST /auth/login/totp with a code.
 */
export type LoginResult =
  | {
      status: 'ok';
      session: AuthenticatedSession;
      requiresEnrollment: boolean;
    }
  | {
      status: 'totp_required';
      challengeToken: string;
      challengeExpiresIn: number;
    };

interface TotpChallengePayload {
  sub: string;
  kind: typeof TOTP_CHALLENGE_KIND;
}

/**
 * Authentication logic — kept thin on purpose. The controller is in charge of
 * setting / clearing cookies; this service only knows about credentials and
 * tokens. Phase 3 additions:
 *   - Two-step login for TOTP users (`step1Login` → `verifyTotpChallenge`)
 *   - TOTP enrollment surface (`startTotpEnrollment` / `confirmTotpEnrollment`)
 *   - Audit hooks emitted at each branch
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly ttlSeconds: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly totp: TotpService,
    private readonly audit: AuditService,
  ) {
    this.ttlSeconds = loadConfig().SESSION_TTL_HOURS * 3600;
  }

  /**
   * Step 1 of login. Verifies email+password and decides whether a TOTP
   * challenge is needed. Always emits a LOGIN_SUCCESS / LOGIN_FAILURE audit
   * record so failed attempts on nonexistent users are still tracked
   * (subjectType='AUTH', actorEmail=the attempted email).
   */
  async step1Login(
    email: string,
    password: string,
    req?: Request,
  ): Promise<LoginResult> {
    const user = await this.prisma.user.findUnique({
      where: { email: email.toLowerCase() },
    });
    // Constant-ish-time fallback: hash even if user missing, so an attacker
    // can't infer email existence from response timing.
    const hash = user?.passwordHash ?? FAKE_HASH_FOR_TIMING;
    const ok = await argon2.verify(hash, password).catch(() => false);
    if (!user || !ok || !user.isActive) {
      await this.audit.record({
        action: 'LOGIN_FAILURE',
        actorId: user?.id ?? null,
        actorEmail: email,
        subjectType: 'AUTH',
        payload: {
          reason: !user
            ? 'unknown_user'
            : !ok
              ? 'bad_password'
              : 'inactive_user',
        },
        req,
      });
      throw new UnauthorizedException('Invalid email or password.');
    }

    // TOTP required — issue a short-lived challenge token, NOT a session.
    if (user.totpEnabled) {
      const challengeToken = await this.jwt.signAsync(
        { sub: user.id, kind: TOTP_CHALLENGE_KIND } satisfies TotpChallengePayload,
        { expiresIn: TOTP_CHALLENGE_TTL_SECONDS },
      );
      // Don't emit LOGIN_SUCCESS yet — password was correct but session not
      // issued. Emit it on TOTP verification. (We could emit a separate
      // TOTP_CHALLENGE_ISSUED event but it's noise; skip for now.)
      return {
        status: 'totp_required',
        challengeToken,
        challengeExpiresIn: TOTP_CHALLENGE_TTL_SECONDS,
      };
    }

    // No TOTP — issue the session immediately. For DEVOPS, force enrollment
    // on the next page load (requiresEnrollment surfaces to the UI which
    // redirects to /setup-2fa). NORMAL users skip enrollment.
    const session = await this.issueSession(user);
    void this.audit.record({
      action: 'LOGIN_SUCCESS',
      actorId: user.id,
      actorEmail: user.email,
      subjectType: 'AUTH',
      payload: { totpUsed: false },
      req,
    });
    return {
      status: 'ok',
      session,
      requiresEnrollment: user.role === 'DEVOPS',
    };
  }

  /**
   * Step 2 of login. Verifies the challenge JWT + the TOTP code, then issues
   * a real session. Throws on any failure — the caller maps that to a 401.
   */
  async verifyTotpChallenge(
    challengeToken: string,
    code: string,
    req?: Request,
  ): Promise<AuthenticatedSession> {
    let payload: TotpChallengePayload;
    try {
      payload = await this.jwt.verifyAsync<TotpChallengePayload>(challengeToken);
    } catch {
      throw new UnauthorizedException('TOTP challenge expired. Sign in again.');
    }
    if (payload.kind !== TOTP_CHALLENGE_KIND) {
      throw new UnauthorizedException('Invalid challenge.');
    }
    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || !user.isActive || !user.totpEnabled) {
      throw new UnauthorizedException('Session no longer valid.');
    }
    const secret = this.decryptUserTotp(user);
    if (!secret || !this.totp.verify(secret, code)) {
      await this.audit.record({
        action: 'LOGIN_FAILURE',
        actorId: user.id,
        actorEmail: user.email,
        subjectType: 'AUTH',
        payload: { reason: 'bad_totp' },
        req,
      });
      throw new UnauthorizedException('Invalid TOTP code.');
    }
    const session = await this.issueSession(user);
    void this.audit.record({
      action: 'LOGIN_SUCCESS',
      actorId: user.id,
      actorEmail: user.email,
      subjectType: 'AUTH',
      payload: { totpUsed: true },
      req,
    });
    return session;
  }

  /**
   * Returns the QR + otpauth URL for TOTP setup. Critical invariant: a
   * partial enrollment's secret is REUSED across page reloads. Phase 3
   * originally generated a fresh secret on every call, which silently
   * invalidated codes if the user refreshed /setup-2fa or React StrictMode
   * fired the effect twice — they'd scan QR_S1 with their authenticator,
   * submit a code, but the server had already moved on to QR_S2.
   *
   * Rules:
   *   - totpEnabled === true → reject (caller has to disable first to rotate).
   *   - secret already stored, totpEnabled === false → reuse it. Regenerate
   *     the QR from the stored secret so the UI gets a fresh image but the
   *     same underlying key the authenticator app already knows about.
   *   - no secret stored → generate fresh, persist encrypted.
   */
  async startTotpEnrollment(userId: string, req?: Request) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found.');
    if (user.totpEnabled) {
      throw new ConflictException(
        'TOTP is already enabled. Disable it first to re-enroll.',
      );
    }

    let secret = this.decryptUserTotp(user);
    if (!secret) {
      secret = this.totp.generateSecret();
      const blob = this.totp.encryptSecret(secret);
      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          totpSecretCiphertext: blob.ciphertext,
          totpSecretIv: blob.iv,
          totpSecretAuthTag: blob.authTag,
          // Defensive: ensure totpEnabled stays false during enrollment.
          totpEnabled: false,
          totpEnrolledAt: null,
        },
      });
      void this.audit.record({
        action: 'TOTP_ENROLL_STARTED',
        actorId: user.id,
        actorEmail: user.email,
        subjectType: 'USER',
        subjectId: user.id,
        req,
      });
    }

    const { otpauthUrl, qrCodeDataUrl } = await this.totp.buildEnrollmentArtifacts(
      user.email,
      secret,
    );
    return { otpauthUrl, qrCodeDataUrl };
  }

  /**
   * Verifies the first TOTP code the user types from their authenticator app,
   * then flips totpEnabled=true. Without this confirmation step, a typo at
   * enrollment time could lock the user out.
   */
  async confirmTotpEnrollment(userId: string, code: string, req?: Request) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found.');
    if (user.totpEnabled) {
      throw new ConflictException('TOTP is already enabled.');
    }
    const secret = this.decryptUserTotp(user);
    if (!secret) {
      throw new BadRequestException(
        'TOTP enrollment was not started — open /setup-2fa to generate a code.',
      );
    }
    if (!this.totp.verify(secret, code)) {
      // Log enough to triage the two common causes without leaking the
      // secret itself: what the server thinks the current code is and the
      // first chars of the secret (for spotting a secret-rotation bug vs
      // pure clock drift). The submitted code is also logged.
      const expected = this.totp.generateCurrent(secret);
      this.logger.warn(
        `TOTP confirm failed for ${user.email}: submitted=${code}, server-expected=${expected}, secretPrefix=${secret.slice(0, 4)}…`,
      );
      throw new BadRequestException('Invalid code. Try again.');
    }
    await this.prisma.user.update({
      where: { id: user.id },
      data: { totpEnabled: true, totpEnrolledAt: new Date() },
    });
    void this.audit.record({
      action: 'TOTP_ENABLED',
      actorId: user.id,
      actorEmail: user.email,
      subjectType: 'USER',
      subjectId: user.id,
      req,
    });
    return { ok: true };
  }

  /**
   * Self-service TOTP disable. Requires a current valid code (so a stolen
   * session cookie alone can't strip the second factor). DEVOPS users are
   * blocked from disabling their own TOTP — they have to ask another DEVOPS
   * to clear it via the admin endpoint (or the CLI), which forces a
   * two-person discussion. NORMAL users can self-disable freely.
   */
  async disableTotp(userId: string, code: string, req?: Request) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found.');
    if (!user.totpEnabled) {
      throw new ConflictException('TOTP is not enabled.');
    }
    if (user.role === 'DEVOPS') {
      throw new ForbiddenException(
        'DEVOPS users cannot self-disable TOTP. Ask another DEVOPS to reset it.',
      );
    }
    const secret = this.decryptUserTotp(user);
    if (!secret || !this.totp.verify(secret, code)) {
      throw new BadRequestException('Invalid code.');
    }
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        totpEnabled: false,
        totpSecretCiphertext: null,
        totpSecretIv: null,
        totpSecretAuthTag: null,
        totpEnrolledAt: null,
      },
    });
    void this.audit.record({
      action: 'TOTP_DISABLED',
      actorId: user.id,
      actorEmail: user.email,
      subjectType: 'USER',
      subjectId: user.id,
      req,
    });
    return { ok: true };
  }

  /**
   * Admin-initiated TOTP reset (different DEVOPS clearing someone else's TOTP
   * — e.g., after a lost device). Doesn't require the target's code, only the
   * admin's session + role. Audited with both actor and subject.
   */
  async adminResetTotp(
    actorId: string,
    targetUserId: string,
    req?: Request,
  ): Promise<void> {
    const target = await this.prisma.user.findUnique({ where: { id: targetUserId } });
    if (!target) throw new NotFoundException('User not found.');
    await this.prisma.user.update({
      where: { id: target.id },
      data: {
        totpEnabled: false,
        totpSecretCiphertext: null,
        totpSecretIv: null,
        totpSecretAuthTag: null,
        totpEnrolledAt: null,
      },
    });
    void this.audit.record({
      action: 'TOTP_RESET_BY_ADMIN',
      actorId,
      subjectType: 'USER',
      subjectId: target.id,
      payload: { targetEmail: target.email },
      req,
    });
  }

  /**
   * Returns the public-safe shape of the currently-authenticated user. Used
   * by the /auth/me endpoint after the global guard has populated req.user.
   */
  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        role: true,
        displayName: true,
        isActive: true,
        totpEnabled: true,
      },
    });
    if (!user || !user.isActive) {
      throw new UnauthorizedException('Session no longer valid.');
    }
    return user;
  }

  /** Argon2id hash for password storage. Centralised so the CLI bootstrap reuses identical parameters. */
  static hashPassword(password: string): Promise<string> {
    return argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
    });
  }

  // ---------- internals ----------

  private async issueSession(
    user: {
      id: string;
      email: string;
      role: 'NORMAL' | 'DEVOPS';
      displayName: string | null;
      totpEnabled: boolean;
    },
  ): Promise<AuthenticatedSession> {
    // Track sign-in (best effort; never block login on this).
    void this.prisma.user
      .update({ where: { id: user.id }, data: { lastLoginAt: new Date() } })
      .catch(() => undefined);

    const token = await this.jwt.signAsync(
      { sub: user.id, email: user.email, role: user.role },
      { expiresIn: this.ttlSeconds },
    );
    return {
      token,
      expiresInSeconds: this.ttlSeconds,
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        displayName: user.displayName,
        totpEnabled: user.totpEnabled,
      },
    };
  }

  private decryptUserTotp(user: {
    totpSecretCiphertext: Buffer | null;
    totpSecretIv: Buffer | null;
    totpSecretAuthTag: Buffer | null;
  }): string | null {
    if (
      !user.totpSecretCiphertext ||
      !user.totpSecretIv ||
      !user.totpSecretAuthTag
    ) {
      return null;
    }
    try {
      return this.totp.decryptSecret({
        ciphertext: user.totpSecretCiphertext,
        iv: user.totpSecretIv,
        authTag: user.totpSecretAuthTag,
      });
    } catch (err) {
      // A failed decrypt almost certainly means the encryption key was
      // rotated without re-encrypting existing rows. Log loudly so it gets
      // noticed.
      this.logger.error(
        `Failed to decrypt TOTP secret — key rotation issue? ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }
}

// A precomputed argon2 hash of an unrelated string — used as a timing-safe
// fallback when the user lookup misses. The point isn't to be secret; it's
// to ensure the password comparison path runs the same number of cycles
// whether or not the email matches a real account.
const FAKE_HASH_FOR_TIMING =
  '$argon2id$v=19$m=19456,t=2,p=1$YzhhMzgxNDAtMjkzNi00YzU3LTllNTY$pBkqQAUm8wG/2yhTH4QkjEqRO6MTYvJj4qLxGyqHPaY';
