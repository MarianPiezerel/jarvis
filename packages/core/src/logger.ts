import pino, { type Logger, type LoggerOptions } from "pino";
import { redact } from "./redact.js";

export type { Logger };

export function createLogger(name: string, level = process.env.LOG_LEVEL ?? "info"): Logger {
  const options: LoggerOptions = {
    name,
    level,
    // Structured redaction of well-known fields, then value-level redaction of everything else.
    redact: {
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        'res.headers["set-cookie"]',
        "*.password",
        "*.apiKey",
        "*.token",
        "*.secret",
      ],
      censor: "[REDACTED]",
    },
    hooks: {
      logMethod(args, method) {
        method.apply(this, args.map((a) => redact(a)) as Parameters<typeof method>);
      },
    },
    formatters: { level: (label) => ({ level: label }) },
  };
  return pino(options);
}
