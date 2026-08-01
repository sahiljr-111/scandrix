import * as argon2 from 'argon2';
import { BadRequestException, ConflictException, UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';

/**
 * Auth-flow unit tests. Mocked Prisma + Jwt + TotpService + AuditService —
 * no DB, no Redis, no app bootstrap. We're testing the decision tree
 * inside AuthService.step1Login + confirmTotpEnrollment because those are
 * the gates that protect every DEVOPS action.
 *
 * Critical assertions (each one corresponds to a way the auth flow could
 * silently break in production):
 *   - bad password → 401, never returns user.id
 *   - good password + DEVOPS without TOTP → session issued, requiresEnrollment=true
 *   - good password + DEVOPS with TOTP → session WITHHELD, challenge token returned
 *   - inactive user → 401 even with correct password (covers off-boarding)
 *   - confirm TOTP with wrong code → 400, totpEnabled stays false
 *   - confirm TOTP with right code → totpEnabled flipped to true, audit emitted
 */
jest.mock('@scandrix/config', () => ({
  loadConfig: () => ({
    SESSION_TTL_HOURS: 8,
    SESSION_JWT_SECRET: 'test-secret-at-least-32-characters-long-okay',
    CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
  }),
}));

interface MockUser {
  id: string;
  email: string;
  passwordHash: string;
  role: 'NORMAL' | 'DEVOPS';
  isActive: boolean;
  totpEnabled: boolean;
  displayName: string | null;
  totpSecretCiphertext: Buffer | null;
  totpSecretIv: Buffer | null;
  totpSecretAuthTag: Buffer | null;
}

function makeService(opts: { user?: MockUser | null; verifyTotp?: jest.Mock } = {}) {
  const userRow = opts.user;
  const prismaMock = {
    user: {
      findUnique: jest.fn().mockResolvedValue(userRow ?? null),
      update: jest.fn().mockResolvedValue(userRow ?? null),
    },
  };
  const jwtMock = {
    signAsync: jest.fn().mockResolvedValue('signed-jwt'),
    verifyAsync: jest.fn(),
  };
  const totpMock = {
    verify: opts.verifyTotp ?? jest.fn().mockReturnValue(true),
    generateEnrollment: jest.fn().mockResolvedValue({
      secret: 'BASE32SECRET',
      otpauthUrl: 'otpauth://totp/x',
      qrCodeDataUrl: 'data:image/png;base64,xxx',
    }),
    generateSecret: jest.fn().mockReturnValue('BASE32SECRET'),
    buildEnrollmentArtifacts: jest.fn().mockResolvedValue({
      otpauthUrl: 'otpauth://totp/x',
      qrCodeDataUrl: 'data:image/png;base64,xxx',
    }),
    encryptSecret: jest.fn().mockReturnValue({
      ciphertext: Buffer.from('c'),
      iv: Buffer.from('i'),
      authTag: Buffer.from('a'),
    }),
    decryptSecret: jest.fn().mockReturnValue('BASE32SECRET'),
    generateCurrent: jest.fn().mockReturnValue('111111'),
  };
  const auditMock = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new AuthService(
    prismaMock as never,
    jwtMock as never,
    totpMock as never,
    auditMock as never,
  );
  return { service, prismaMock, jwtMock, totpMock, auditMock };
}

const VALID_HASH_PROMISE = argon2.hash('correct-password', {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
});

function userFixture(overrides: Partial<MockUser> = {}): Promise<MockUser> {
  return VALID_HASH_PROMISE.then((hash) => ({
    id: 'user-1',
    email: 'dev@cars24.com',
    passwordHash: hash,
    role: 'NORMAL',
    isActive: true,
    totpEnabled: false,
    displayName: 'Dev',
    totpSecretCiphertext: null,
    totpSecretIv: null,
    totpSecretAuthTag: null,
    ...overrides,
  }));
}

describe('AuthService.step1Login', () => {
  it('rejects an unknown email with 401 (no info leak)', async () => {
    const { service, auditMock } = makeService({ user: null });
    await expect(
      service.step1Login('nobody@cars24.com', 'whatever'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    // Audit still records the failure, with no actorId (unknown user).
    expect(auditMock.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'LOGIN_FAILURE', actorId: null }),
    );
  });

  it('rejects wrong password with 401 + LOGIN_FAILURE audit', async () => {
    const user = await userFixture();
    const { service, auditMock } = makeService({ user });
    await expect(
      service.step1Login(user.email, 'wrong-password'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(auditMock.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'LOGIN_FAILURE',
        actorId: user.id,
        payload: expect.objectContaining({ reason: 'bad_password' }),
      }),
    );
  });

  it('refuses deactivated user even with correct password', async () => {
    const user = await userFixture({ isActive: false });
    const { service } = makeService({ user });
    await expect(
      service.step1Login(user.email, 'correct-password'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('NORMAL user with correct password → ok status, no enrollment required', async () => {
    const user = await userFixture({ role: 'NORMAL', totpEnabled: false });
    const { service, jwtMock } = makeService({ user });
    const result = await service.step1Login(user.email, 'correct-password');
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.requiresEnrollment).toBe(false);
      expect(result.session.user.email).toBe(user.email);
    }
    expect(jwtMock.signAsync).toHaveBeenCalled();
  });

  it('DEVOPS user without TOTP → ok status, requiresEnrollment=true', async () => {
    const user = await userFixture({ role: 'DEVOPS', totpEnabled: false });
    const { service } = makeService({ user });
    const result = await service.step1Login(user.email, 'correct-password');
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.requiresEnrollment).toBe(true);
    }
  });

  it('DEVOPS with TOTP → totp_required, session NOT issued yet', async () => {
    const user = await userFixture({ role: 'DEVOPS', totpEnabled: true });
    const { service, jwtMock } = makeService({ user });
    const result = await service.step1Login(user.email, 'correct-password');
    expect(result.status).toBe('totp_required');
    if (result.status === 'totp_required') {
      expect(result.challengeToken).toBe('signed-jwt');
    }
    // Only the challenge JWT, not a full session.
    expect(jwtMock.signAsync).toHaveBeenCalledTimes(1);
    expect(jwtMock.signAsync).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'totp_challenge' }),
      expect.anything(),
    );
  });
});

describe('AuthService.confirmTotpEnrollment', () => {
  it('rejects when no enrollment was started (no secret stored)', async () => {
    const user = await userFixture({ totpSecretCiphertext: null });
    const { service } = makeService({ user });
    await expect(service.confirmTotpEnrollment(user.id, '123456')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejects with 400 on wrong code, does NOT flip totpEnabled', async () => {
    const user = await userFixture({
      totpSecretCiphertext: Buffer.from('c'),
      totpSecretIv: Buffer.from('i'),
      totpSecretAuthTag: Buffer.from('a'),
    });
    const { service, prismaMock } = makeService({
      user,
      verifyTotp: jest.fn().mockReturnValue(false),
    });
    await expect(service.confirmTotpEnrollment(user.id, '000000')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    // No flip to totpEnabled=true.
    expect(prismaMock.user.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ totpEnabled: true }) }),
    );
  });

  it('flips totpEnabled=true and audits TOTP_ENABLED on valid code', async () => {
    const user = await userFixture({
      totpSecretCiphertext: Buffer.from('c'),
      totpSecretIv: Buffer.from('i'),
      totpSecretAuthTag: Buffer.from('a'),
    });
    const { service, prismaMock, auditMock } = makeService({ user });
    await service.confirmTotpEnrollment(user.id, '123456');
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ totpEnabled: true, totpEnrolledAt: expect.any(Date) }),
      }),
    );
    expect(auditMock.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'TOTP_ENABLED' }),
    );
  });

  it('refuses re-enrollment when totpEnabled already true', async () => {
    const user = await userFixture({ totpEnabled: true });
    const { service } = makeService({ user });
    await expect(service.confirmTotpEnrollment(user.id, '123456')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});
