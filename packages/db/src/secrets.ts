import { encryptSecret, decryptSecret, registerSecretValue, badRequest } from "@jarvis/core";
import { eq, asc } from "drizzle-orm";
import type { Database } from "./client.js";
import { secrets } from "./schema.js";

const NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/;

export interface SecretInfo {
  name: string;
  description: string | null;
  isSet: true;
  updatedAt: Date;
}

/**
 * Encrypted secret vault. Values are AES-256-GCM encrypted with the master key,
 * bound to their name via AAD. Listing never returns values.
 */
export class SecretsService {
  constructor(
    private readonly db: Database,
    private readonly masterKey: string,
  ) {}

  static validateName(name: string): void {
    if (!NAME_RE.test(name)) throw badRequest("Secret names must be UPPER_SNAKE_CASE (2-64 chars)", "invalid_secret_name");
  }

  async list(): Promise<SecretInfo[]> {
    const rows = await this.db
      .select({ name: secrets.name, description: secrets.description, updatedAt: secrets.updatedAt })
      .from(secrets)
      .orderBy(asc(secrets.name));
    return rows.map((r) => ({ ...r, isSet: true as const }));
  }

  async set(name: string, value: string, description?: string | null): Promise<void> {
    SecretsService.validateName(name);
    if (!value) throw badRequest("Secret value cannot be empty");
    const valueEnc = encryptSecret(value, this.masterKey, name);
    await this.db
      .insert(secrets)
      .values({ name, valueEnc, description: description ?? null })
      .onConflictDoUpdate({
        target: secrets.name,
        set: { valueEnc, ...(description !== undefined ? { description } : {}), updatedAt: new Date() },
      });
    registerSecretValue(value);
  }

  /** Server-side only. Never return the result to a client or a model. */
  async get(name: string): Promise<string | null> {
    const [row] = await this.db.select({ valueEnc: secrets.valueEnc }).from(secrets).where(eq(secrets.name, name));
    if (!row) return null;
    const value = decryptSecret(row.valueEnc, this.masterKey, name);
    registerSecretValue(value);
    return value;
  }

  async delete(name: string): Promise<boolean> {
    const res = await this.db.delete(secrets).where(eq(secrets.name, name)).returning({ name: secrets.name });
    return res.length > 0;
  }

  /** Registers every stored value with the redactor so logs can never leak them. */
  async primeRedactor(): Promise<void> {
    const rows = await this.db.select({ name: secrets.name, valueEnc: secrets.valueEnc }).from(secrets);
    for (const r of rows) {
      try {
        registerSecretValue(decryptSecret(r.valueEnc, this.masterKey, r.name));
      } catch {
        // wrong master key or corrupted row: surfaced by readiness check
      }
    }
  }
}
