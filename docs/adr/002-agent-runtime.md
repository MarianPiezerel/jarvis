# ADR-002: Agent runtime

Date: 2026-12-13 · Status: Accepted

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
