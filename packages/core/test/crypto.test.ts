import { describe, it, expect } from "vitest";
import { encryptSecret, decryptSecret, generateMasterKey, safeEqual, sha256 } from "../src/index.js";

describe("secret encryption", () => {
  const key = generateMasterKey();

  it("round-trips values", () => {
    const enc = encryptSecret("sk-ant-hello-world", key, "ANTHROPIC_API_KEY");
    expect(enc.startsWith("v1:")).toBe(true);
    expect(enc).not.toContain("hello");
    expect(decryptSecret(enc, key, "ANTHROPIC_API_KEY")).toBe("sk-ant-hello-world");
  });

  it("uses a fresh IV every time", () => {
    expect(encryptSecret("same", key)).not.toBe(encryptSecret("same", key));
  });

  it("rejects the wrong key", () => {
    const enc = encryptSecret("value", key);
    expect(() => decryptSecret(enc, generateMasterKey())).toThrow();
  });

  it("binds ciphertext to its name (AAD)", () => {
    const enc = encryptSecret("value", key, "A_KEY");
    expect(() => decryptSecret(enc, key, "B_KEY")).toThrow();
  });

  it("detects tampering", () => {
    const parts = encryptSecret("value", key).split(":");
    const ct = Buffer.from(parts[3]!, "base64");
    ct[0] = ct[0]! ^ 0xff;
    parts[3] = ct.toString("base64");
    expect(() => decryptSecret(parts.join(":"), key)).toThrow();
  });

  it("rejects malformed master keys", () => {
    expect(() => encryptSecret("x", Buffer.alloc(16).toString("base64"))).toThrow(/32 bytes/);
  });

  it("helpers", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
    expect(sha256("x")).toHaveLength(64);
  });
});
