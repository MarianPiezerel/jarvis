import { describe, it, expect, beforeEach } from "vitest";
import { redact, redactString, registerSecretValue, clearRegisteredSecrets, REDACTED } from "../src/index.js";

describe("redaction", () => {
  beforeEach(() => clearRegisteredSecrets());

  it("redacts registered secret values anywhere in strings", () => {
    registerSecretValue("my-custom-secret-123");
    expect(redactString("token=my-custom-secret-123; ok")).toBe(`token=${REDACTED}; ok`);
  });

  it("ignores very short values to avoid over-redaction", () => {
    registerSecretValue("abc");
    expect(redactString("abc abc")).toBe("abc abc");
  });

  // Fake tokens are assembled at runtime so secret scanners don't flag the test file.
  const fake = (prefix: string, body: string) => prefix + body;
  it.each([
    ["anthropic", `key ${fake("sk-ant-", "api03-AAAAAAAAAAAAAAAAAAAAAAAA")} end`],
    ["github", fake("ghp_", "ABCDEFGHIJKLMNOPQRSTUVWXYZ123456")],
    ["shopify", fake("shp" + "at_", "0123456789abcdef0123456789abcdef")],
    ["telegram", fake("123456789:", "AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw1")],
    ["jwt", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop"],
  ])("redacts %s token patterns", (_n, input) => {
    expect(redactString(input)).toContain(REDACTED);
  });

  it("deep-redacts objects and sensitive keys", () => {
    const out = redact({ user: "a", password: "hunter2", nested: { apiKey: "x1", list: ["sk-ant-AAAAAAAAAAAAAAAA"] } });
    expect(out).toEqual({ user: "a", password: REDACTED, nested: { apiKey: REDACTED, list: [REDACTED] } });
  });

  it("handles cycles", () => {
    const a: Record<string, unknown> = { x: 1 };
    a.self = a;
    expect(redact(a)).toEqual({ x: 1, self: "[Circular]" });
  });
});
