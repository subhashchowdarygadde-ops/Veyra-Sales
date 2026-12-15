import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Encryption of secrets stored in the database (payment gateway API keys and webhook secrets).
 * AES-256-GCM with a key that lives outside the database (GATEWAY_SECRETS_KEY, injected from the
 * secret manager in production). Layout: version (1 byte) | IV (12) | auth tag (16) | ciphertext.
 * The organization id is bound as additional authenticated data, so a ciphertext copied to another
 * tenant's row does not decrypt. Version 1 is the only key today; rotation adds version 2 and
 * re-encrypts rows on next write.
 */
const VERSION = 1;

export class SecretBox {
  private readonly key: Buffer;

  constructor(base64Key: string) {
    const key = Buffer.from(base64Key, "base64");
    if (key.length !== 32) throw new Error("GATEWAY_SECRETS_KEY must be 32 bytes, base64-encoded");
    this.key = key;
  }

  seal(plaintext: string, orgId: string): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(orgId));
    const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), body]);
  }

  open(sealed: Buffer, orgId: string): string {
    if (sealed.length < 29 || sealed[0] !== VERSION) throw new Error("Unknown secret format");
    const decipher = createDecipheriv("aes-256-gcm", this.key, sealed.subarray(1, 13));
    decipher.setAAD(Buffer.from(orgId));
    decipher.setAuthTag(sealed.subarray(13, 29));
    return Buffer.concat([decipher.update(sealed.subarray(29)), decipher.final()]).toString("utf8");
  }
}

/** "sk_test_…4242": enough to recognise a key, never enough to use it. */
export function secretHint(secret: string): string {
  const prefix = /^([A-Za-z]+_(?:test|live)_)/.exec(secret)?.[1] ?? "";
  return `${prefix.slice(0, 12)}…${secret.slice(-4)}`;
}
