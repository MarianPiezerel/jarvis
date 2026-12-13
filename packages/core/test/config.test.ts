import { describe, it, expect } from "vitest";
import { loadConfig, generateMasterKey } from "../src/index.js";

const base = {
  DATABASE_URL: "postgres://x:y@localhost/z",
  JARVIS_MASTER_KEY: generateMasterKey(),
  SESSION_SECRET: "s".repeat(40),
};

describe("config", () => {
  it("applies defaults", () => {
    const c = loadConfig(base);
    expect(c.API_PORT).toBe(4000);
    expect(c.COOKIE_SECURE).toBe(false);
  });

  it("parses booleans from strings", () => {
    expect(loadConfig({ ...base, COOKIE_SECURE: "true" }).COOKIE_SECURE).toBe(true);
  });

  it("rejects an invalid master key with a helpful message", () => {
    expect(() => loadConfig({ ...base, JARVIS_MASTER_KEY: "short" })).toThrow(/JARVIS_MASTER_KEY/);
  });

  it("rejects a short session secret", () => {
    expect(() => loadConfig({ ...base, SESSION_SECRET: "short" })).toThrow(/SESSION_SECRET/);
  });
});
