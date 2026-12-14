import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { v7 as uuidv7 } from "uuid";

/** Time-ordered UUIDv7 for primary keys (better index locality than v4). */
export const newId = (): string => uuidv7();

/** URL-safe random secret token (default 32 bytes). Only its hash is ever stored. */
export const newToken = (bytes = 32): string => randomBytes(bytes).toString("base64url");

export const hashToken = (token: string): Buffer => createHash("sha256").update(token).digest();

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
