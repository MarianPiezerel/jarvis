import { createCipheriv, createDecipheriv, randomBytes, createHash, timingSafeEqual } from "node:crypto";

const ALGO = "aes-256-gcm";
const VERSION = "v1";

function keyFrom(masterKeyB64: string): Buffer {
  const key = Buffer.from(masterKeyB64, "base64");
  if (key.length !== 32) throw new Error("Master key must decode to exactly 32 bytes");
  return key;
}

/** Encrypts a UTF-8 string. Output: v1:<iv>:<tag>:<ciphertext> (base64 parts). */
export function encryptSecret(plaintext: string, masterKeyB64: string, aad = ""): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, keyFrom(masterKeyB64), iv);
  if (aad) cipher.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64"), tag.toString("base64"), ct.toString("base64")].join(":");
}

export function decryptSecret(payload: string, masterKeyB64: string, aad = ""): string {
  const [version, ivB64, tagB64, ctB64] = payload.split(":");
  if (version !== VERSION || !ivB64 || !tagB64 || ctB64 === undefined) throw new Error("Unsupported secret format");
  const decipher = createDecipheriv(ALGO, keyFrom(masterKeyB64), Buffer.from(ivB64, "base64"));
  if (aad) decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(ctB64, "base64")), decipher.final()]).toString("utf8");
}

export function generateMasterKey(): string {
  return randomBytes(32).toString("base64");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
