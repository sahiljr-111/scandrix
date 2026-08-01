import { Injectable } from '@nestjs/common';
import { authenticator } from 'otplib';
import { toDataURL as toQrDataUrl } from 'qrcode';
import { decrypt, encrypt, loadKeyFromBase64, type EncryptedBlob } from '@scandrix/crypto';
import { loadConfig } from '@scandrix/config';
import { TOTP_ISSUER } from './auth.constants';

/**
 * RFC 6238 TOTP — 30s window, 6-digit codes, SHA-1 (the universal default that
 * every authenticator app supports). We allow a +/- 1 step window for clock
 * skew which keeps the surface area tight (only ~90s of validity per code).
 *
 * The secret is encrypted at rest with the same AES-256-GCM key already used
 * for `EncryptedCredential` (CREDENTIAL_ENCRYPTION_KEY). Reusing that key here
 * means we don't introduce a new KMS rotation surface; if the credential key
 * is rotated, TOTP secrets must be re-encrypted in the same migration.
 */
@Injectable()
export class TotpService {
  private readonly encryptionKey: Buffer;

  constructor() {
    authenticator.options = {
      digits: 6,
      step: 30,
      // ±2 steps of skew → ~150s tolerance window. The conservative ±1 default
      // is fine for fresh servers, but real-world deployments routinely drift
      // 30-60s (laptops in sleep, VMs without NTP, mobile clocks). Widening
      // to 2 trades a sliver of attacker advantage for fewer "invalid code"
      // bounces by users with the right code.
      window: 2,
    };
    this.encryptionKey = loadKeyFromBase64(loadConfig().CREDENTIAL_ENCRYPTION_KEY);
  }

  generateSecret(): string {
    return authenticator.generateSecret();
  }

  /**
   * Builds the otpauth:// URL + a data: URL for the QR code we render in
   * /setup-2fa. Stateless — the caller decides which secret to use (a fresh
   * one for first-time enrollment, the existing one when the user refreshes
   * mid-setup). Keeping this split from generateSecret() is what lets us
   * regenerate the QR for an in-progress enrollment without rotating the
   * secret — which was Phase 3's silent bug.
   */
  async buildEnrollmentArtifacts(
    email: string,
    secret: string,
  ): Promise<{ otpauthUrl: string; qrCodeDataUrl: string }> {
    const otpauthUrl = authenticator.keyuri(email, TOTP_ISSUER, secret);
    const qrCodeDataUrl = await toQrDataUrl(otpauthUrl, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 256,
    });
    return { otpauthUrl, qrCodeDataUrl };
  }

  /**
   * Returns what the server thinks the current 6-digit code is. ONLY used in
   * diagnostic logging when verify() rejects an enrollment code — never
   * returned to the client. Helps distinguish clock drift from secret-rotation
   * bugs in the logs.
   */
  generateCurrent(secret: string): string {
    return authenticator.generate(secret);
  }

  /**
   * Constant-time verify via otplib. Accepts a +/- 1 step skew (see options
   * above). Returns false on any malformed input rather than throwing — the
   * caller maps that to a generic "Invalid code" so we don't leak hints
   * about which step the code missed.
   */
  verify(secret: string, code: string): boolean {
    const trimmed = code?.trim();
    if (!trimmed || !/^[0-9]{6}$/.test(trimmed)) return false;
    try {
      return authenticator.check(trimmed, secret);
    } catch {
      return false;
    }
  }

  encryptSecret(plaintext: string): EncryptedBlob {
    return encrypt(plaintext, this.encryptionKey);
  }

  decryptSecret(blob: EncryptedBlob): string {
    return decrypt(blob, this.encryptionKey);
  }
}
