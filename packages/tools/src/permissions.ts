import type { AnyTool, ToolPolicy } from "./types.js";

export interface Grant {
  toolName: string; // exact name or prefix pattern ending in ".*"
  policy: ToolPolicy;
  scope?: Record<string, unknown>;
}

export interface PolicyDecision {
  policy: ToolPolicy;
  reason: string;
  scope: Record<string, unknown>;
}

const RANK: Record<ToolPolicy, number> = { allow: 0, ask: 1, deny: 2 };
const stricter = (a: ToolPolicy, b: ToolPolicy): ToolPolicy => (RANK[a] >= RANK[b] ? a : b);

function findGrant(grants: Grant[], name: string): Grant | undefined {
  const exact = grants.find((g) => g.toolName === name);
  if (exact) return exact;
  // Longest matching wildcard wins: "mcp.github.*" beats "mcp.*".
  return grants
    .filter((g) => g.toolName.endsWith(".*") && name.startsWith(g.toolName.slice(0, -1)))
    .sort((a, b) => b.toolName.length - a.toolName.length)[0];
}

/**
 * Decides whether an agent may use a tool. Layers, most restrictive wins:
 *  1. tool disabled by the owner → deny
 *  2. agent grant (exact or wildcard) or the tool's default policy
 *  3. agent permission level: read_only may only use read tools; dangerous tools need approval unless elevated
 *  4. owner-mandated approval floor → at least ask
 *  5. server tools cannot pause for approval, so ask → deny
 */
export function decidePolicy(
  tool: AnyTool,
  opts: { grants: Grant[]; permissionLevel: "read_only" | "standard" | "elevated"; toolEnabled?: boolean },
): PolicyDecision {
  if (tool.kind === "internal") return { policy: "allow", reason: "internal", scope: {} };
  if (opts.toolEnabled === false) return { policy: "deny", reason: "tool disabled", scope: {} };

  const grant = findGrant(opts.grants, tool.name);
  let policy: ToolPolicy = grant?.policy ?? tool.defaultPolicy;
  let reason = grant ? `grant ${grant.toolName}` : "default policy";

  if (opts.permissionLevel === "read_only" && tool.risk !== "read") {
    policy = "deny";
    reason = "agent is read-only";
  } else if (tool.risk === "dangerous" && opts.permissionLevel !== "elevated") {
    const p = stricter(policy, "ask");
    if (p !== policy) reason = "dangerous tool requires approval at this permission level";
    policy = p;
  }
  if (tool.approvalFloor) {
    const p = stricter(policy, "ask");
    if (p !== policy) reason = "owner-mandated approval";
    policy = p;
  }
  if (tool.kind === "server" && policy === "ask") {
    policy = "deny";
    reason = "provider-executed tools cannot wait for approval; grant allow to enable";
  }
  return { policy, reason, scope: grant?.scope ?? {} };
}
