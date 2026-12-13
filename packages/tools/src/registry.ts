import { toJsonSchema } from "@jarvis/llm";
import { type Database, tools as toolsTable, sql } from "@jarvis/db";
import type { AnyTool } from "./types.js";

const NAME_RE = /^[a-zA-Z0-9_.-]{1,64}$/;

export class ToolRegistry {
  private readonly tools = new Map<string, AnyTool>();

  register(tool: AnyTool): this {
    if (!NAME_RE.test(tool.name)) throw new Error(`Invalid tool name: ${tool.name}`);
    if (tool.kind === "local" && !tool.execute) throw new Error(`Local tool ${tool.name} needs execute()`);
    this.tools.set(tool.name, tool);
    return this;
  }

  unregister(name: string): void {
    this.tools.delete(name);
  }

  get(name: string): AnyTool | undefined {
    return this.tools.get(name);
  }

  list(): AnyTool[] {
    return [...this.tools.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  inputSchema(tool: AnyTool): Record<string, unknown> {
    return toJsonSchema(tool.schema);
  }

  /** Upserts registry metadata into the tools table (keeps owner's enabled flag). */
  async syncToDb(db: Database, source = "builtin"): Promise<void> {
    for (const t of this.tools.values()) {
      if (t.kind === "internal") continue;
      await db
        .insert(toolsTable)
        .values({
          name: t.name,
          source,
          description: t.description,
          inputSchema: this.inputSchema(t),
          risk: t.risk,
          defaultPolicy: t.defaultPolicy,
          approvalFloor: t.approvalFloor ?? false,
          status: "ok",
        })
        .onConflictDoUpdate({
          target: toolsTable.name,
          set: {
            description: sql`excluded.description`,
            inputSchema: sql`excluded.input_schema`,
            risk: sql`excluded.risk`,
            defaultPolicy: sql`excluded.default_policy`,
            approvalFloor: sql`excluded.approval_floor`,
            updatedAt: new Date(),
          },
        });
    }
  }
}
