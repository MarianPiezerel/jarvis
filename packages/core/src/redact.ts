/**
 * Secret redaction for logs, stored tool I/O and anything shown to users or models.
 * Two layers: registered secret values (exact match) and key-like patterns.
 */
const registered = new Set<string>();

export function registerSecretValue(value: string | undefined | null): void {
  if (value && value.length >= 8) registered.add(value);
}

export function clearRegisteredSecrets(): void {
  registered.clear();
}

const PATTERNS: RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{10,}/g, // Anthropic
  /sk-[A-Za-z0-9]{20,}/g, // OpenAI-style
  /gh[pousr]_[A-Za-z0-9]{20,}/g, // GitHub
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /shpat_[A-Fa-f0-9]{20,}/g, // Shopify admin
  /shpss_[A-Fa-f0-9]{20,}/g,
  /xox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack
  /AKIA[0-9A-Z]{16}/g, // AWS key id
  /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g, // Telegram bot token
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

const SENSITIVE_KEYS = /^(pass(word)?|secret|token|api[_-]?key|authorization|cookie|set-cookie|private[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token)$/i;

export const REDACTED = "[REDACTED]";

export function redactString(input: string): string {
  let out = input;
  for (const value of registered) {
    if (out.includes(value)) out = out.split(value).join(REDACTED);
  }
  for (const re of PATTERNS) out = out.replace(re, REDACTED);
  return out;
}

/** Deep-redacts strings and values under sensitive keys. Safe on cycles. */
export function redact<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value === "string") return redactString(value) as T;
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value as object)) return "[Circular]" as T;
  seen.add(value as object);
  if (Array.isArray(value)) return value.map((v) => redact(v, seen)) as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SENSITIVE_KEYS.test(k) && v != null && v !== "" ? REDACTED : redact(v, seen);
  }
  return out as T;
}
