# ADR-002: Agent runtime

Date: 2026-12-13 · Status: Accepted, revised the same day (see Revision 1)

## Context
The owner asked to evaluate the Claude Agent SDK and other official mechanisms,
not to treat an interactive Claude Code session as the runtime, to keep models
interchangeable per agent, to require human approval for risky actions, and to
track cost per call.

Current official options (checked against Anthropic docs, Dec 2026):
1. Messages API with a self-hosted tool loop (`@anthropic-ai/sdk`).
2. Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`): Claude Code as a library;
   spawns a bundled Claude Code binary; built-in Read/Write/Edit/Bash/Web tools,
   hooks, permission modes, subagents, session persistence, MCP.
3. Managed Agents (beta): Anthropic-hosted agent loop and per-session container,
   versioned agent configs, scheduled deployments.

## Decision
The core runtime is **JARVIS's own agent loop on the Messages API**, behind an
`LLMProvider` interface. The **Claude Agent SDK is used as a tool** (`code_task`)
for the Developer Agent's coding work inside a sandboxed workspace. Managed
Agents is not used now; the `AgentBackend` seam allows adding it later.

## Rationale
- Approvals: our loop can pause on any tool call, persist the transcript, and
  resume hours later after a Telegram tap. This is a first-class need.
- Permissions: per-agent tool grants from the database, a hard approval floor,
  and untrusted-content wrapping are enforced in one place we control.
- Provider independence: the loop depends on `LLMProvider`, not on a vendor
  runtime. Claude is the default implementation.
- Memory and cost: we inject retrieved memory per call and record exact usage
  per agent/task/project from each response.
- The Agent SDK is excellent at coding (file edits, tests, git) and would be
  costly to rebuild, so the Developer Agent delegates to it.
- Managed Agents would move state and execution outside the owner's VPS and bill
  session runtime; it remains an option for heavy sandboxed jobs.

## Consequences
We maintain the loop (≈ a few hundred lines) and must keep up with API changes
(thinking/effort parameters, tool versions). Tests use a scripted provider.

## Revision 1 (2026-12-13): run on the owner's Claude plan, no API key

**Context.** The owner has no Anthropic API key, does not want to buy one, and
asked for JARVIS to run for free on their existing Claude subscription.

**What Anthropic allows (checked Dec 2026).** Claude Code's legal page says
OAuth (plan) sign-in is for the plan's purchaser and that third-party developers
may not offer claude.ai login to *their users* or route other people's requests
through a plan. It also states that this does not prevent an end user from
signing in to the unmodified Claude Code binary with their own subscription. The
Help Center states that Agent SDK and `claude -p` usage signed in with a plan
draws from the plan's usage limits. JARVIS is a single-owner personal system, so
the owner signing in their own Claude Code is within these terms; it must not be
offered to other people.

**Decision.** The default provider is now `claude-code` (`ClaudeCodeProvider`):
JARVIS drives the bundled, unmodified Claude Code binary through the Claude Agent
SDK, signed in with the owner's plan via `pnpm claude:login` (Anthropic's own
flow; JARVIS never handles the credentials). The `anthropic` (API key) provider
stays available per agent but is optional.

**How the JARVIS guarantees are kept on top of Claude Code:**
- *Tools and permissions:* Claude Code's own tools are disabled (`tools` lists only
  `WebSearch`/`WebFetch`, and only when granted). Granted JARVIS tools are exposed
  as an in-process MCP server; each call still runs through `decidePolicy`,
  redaction, untrusted-data wrapping and the `tool_calls` audit. `permissionMode:
  dontAsk`, no user/project settings, and an empty sandbox working directory.
- *Approvals:* a call that needs approval is recorded and **not** performed; the
  session ends. When the owner decides, JARVIS performs the exact approved call
  itself and resumes the same Claude Code session (`resume`) with the outcome.
- *Staying free:* the subprocess gets an allow-listed environment (no API keys,
  no database URL or master key). A run stops if Claude Code reports an API-key
  credential, or that paid extra usage (overage) would be used. Plan calls are
  metered in tokens and recorded at $0.
- *Structured output:* planning/routing/review use the SDK's `outputFormat`.

**Consequences.** Throughput is bounded by the plan's 5-hour and weekly limits,
which JARVIS shares with the owner's own Claude use; when a limit is hit the step
is retried after the reset time. Per-turn control is coarser than the raw
Messages API (Claude Code runs the loop), and each run starts a Claude Code
process (a few seconds of overhead). The Developer Agent can later use Claude
Code's own coding tools in a sandboxed workspace through the same provider.
