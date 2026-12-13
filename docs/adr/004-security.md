# ADR-004: Security model

Date: 2026-12-13 · Status: Accepted

## Decision
- Single owner account (plus optional read-only viewers), Argon2id, cookie
  sessions, CSRF protection, optional TOTP.
- Secrets encrypted with AES-256-GCM using `JARVIS_MASTER_KEY` from env; never
  returned by the API; never placed in prompts; redacted from logs and stored
  tool I/O.
- Every tool call passes a permission gate: agent grant (allow/ask/deny) ∩ tool
  risk ∩ owner-mandated approval floor (money, purchases, external messages,
  publishing, production infra, deleting important data, irreversible actions).
- External content is wrapped as untrusted data and can never raise privileges.
- Dangerous tools run in throwaway Docker containers; without Docker they are
  disabled rather than run on the host.
- Audit log for all security-relevant events.
