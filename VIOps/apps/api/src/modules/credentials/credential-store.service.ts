import { Injectable, NotFoundException } from '@nestjs/common';
import { decrypt, encrypt, loadKeyFromBase64 } from '@scandrix/crypto';
import { loadConfig } from '@scandrix/config';
import { PrismaService } from '../../common/prisma/prisma.service';

/**
 * Persists secrets (PATs, future webhook secrets, future GitHub App private keys)
 * as AES-256-GCM ciphertext rows. Plaintext is never logged or returned by any
 * API endpoint — only consumed in-process by services that need to use the
 * secret to perform a remote operation (e.g. git clone).
 */
@Injectable()
export class CredentialStoreService {
  private readonly key: Buffer;

  constructor(private readonly prisma: PrismaService) {
    const config = loadConfig();
    this.key = loadKeyFromBase64(config.CREDENTIAL_ENCRYPTION_KEY);
  }

  async store(label: string, plaintext: string): Promise<string> {
    const blob = encrypt(plaintext, this.key);
    const existing = await this.prisma.encryptedCredential.findUnique({ where: { label } });
    if (existing) {
      await this.prisma.encryptedCredential.update({
        where: { label },
        data: {
          ciphertext: blob.ciphertext,
          iv: blob.iv,
          authTag: blob.authTag,
          rotatedAt: new Date(),
        },
      });
    } else {
      await this.prisma.encryptedCredential.create({
        data: {
          label,
          ciphertext: blob.ciphertext,
          iv: blob.iv,
          authTag: blob.authTag,
        },
      });
    }
    return label;
  }

  async reveal(label: string): Promise<string> {
    const row = await this.prisma.encryptedCredential.findUnique({ where: { label } });
    if (!row) throw new NotFoundException(`Credential not found: ${label}`);
    return decrypt(
      { ciphertext: Buffer.from(row.ciphertext), iv: Buffer.from(row.iv), authTag: Buffer.from(row.authTag) },
      this.key,
    );
  }

  async delete(label: string): Promise<void> {
    await this.prisma.encryptedCredential.deleteMany({ where: { label } });
  }
}
