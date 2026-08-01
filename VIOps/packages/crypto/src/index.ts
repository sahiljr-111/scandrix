import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12; // GCM standard

export interface EncryptedBlob {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
}

/**
 * AES-256-GCM symmetric encryption. The `key` is a 32-byte secret loaded from
 * env in dev or from KMS in production.
 *
 * Returned blob components are intended to be stored separately (as columns in
 * EncryptedCredential), not concatenated — this keeps the storage shape
 * explicit and migrations easier.
 */
export function encrypt(plaintext: string, key: Buffer): EncryptedBlob {
  assertKey(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return { ciphertext, iv, authTag };
}

export function decrypt(blob: EncryptedBlob, key: Buffer): string {
  assertKey(key);
  const decipher = createDecipheriv(ALGORITHM, key, blob.iv);
  decipher.setAuthTag(blob.authTag);
  const plaintext = Buffer.concat([decipher.update(blob.ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}

export function loadKeyFromBase64(b64: string): Buffer {
  const key = Buffer.from(b64, 'base64');
  assertKey(key);
  return key;
}

export function generateKey(): string {
  return randomBytes(KEY_BYTES).toString('base64');
}

function assertKey(key: Buffer): void {
  if (key.length !== KEY_BYTES) {
    throw new Error(`Encryption key must be ${KEY_BYTES} bytes (got ${key.length}).`);
  }
}
