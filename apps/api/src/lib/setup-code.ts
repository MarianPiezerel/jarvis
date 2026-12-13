import { randomToken, safeEqual } from "@jarvis/core";

/**
 * One-time code required to create the first owner account from the web UI.
 * Printed to the API log at start-up while no user exists, so only someone with
 * access to the server can claim the instance.
 */
let code: string | null = null;

export function issueSetupCode(): string {
  code ??= randomToken(9);
  return code;
}

export function checkSetupCode(candidate: string): boolean {
  return code !== null && safeEqual(candidate.trim(), code);
}

export function clearSetupCode(): void {
  code = null;
}
