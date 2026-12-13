import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  timestamp,
  boolean,
  integer,
  jsonb,
  numeric,
  index,
  uniqueIndex,
  primaryKey,
  vector,
  bigserial,
  pgEnum,
} from "drizzle-orm/pg-core";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** Embedding dimension of the default local model (bge-small-en-v1.5). */
export const EMBEDDING_DIM = 384;

// ---------- Enums ----------
export const userRole = pgEnum("user_role", ["owner", "viewer"]);
export const permissionLevel = pgEnum("permission_level", ["read_only", "standard", "elevated"]);
export const toolPolicy = pgEnum("tool_policy", ["allow", "ask", "deny"]);
export const toolRisk = pgEnum("tool_risk", ["read", "write", "external", "dangerous"]);
export const taskStatus = pgEnum("task_status", [
  "queued",
  "planning",
  "running",
  "awaiting_approval",
  "reviewing",
  "completed",
  "failed",
  "cancelled",
]);
export const stepStatus = pgEnum("step_status", [
  "pending",
  "queued",
  "running",
  "awaiting_approval",
  "completed",
  "failed",
  "skipped",
  "cancelled",
]);
export const approvalStatus = pgEnum("approval_status", ["pending", "approved", "rejected", "expired"]);
export const memoryScope = pgEnum("memory_scope", ["global", "project", "agent"]);
export const memoryKind = pgEnum("memory_kind", [
  "preference",
  "fact",
  "decision",
  "instruction",
  "episode",
  "procedure",
  "document_chunk",
  "scratch",
]);
export const projectStatus = pgEnum("project_status", ["active", "paused", "archived"]);
export const messageRole = pgEnum("message_role", ["user", "assistant", "system"]);

// ---------- Identity ----------
export const users = pgTable("users", {
  id: id(),
  email: text("email").notNull().unique(),
  displayName: text("display_name").notNull(),
  passwordHash: text("password_hash").notNull(),
  role: userRole("role").notNull().default("owner"),
  totpSecretEnc: text("totp_secret_enc"),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(), // sha256 of the cookie token
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    csrfToken: text("csrf_token").notNull(),
    userAgent: text("user_agent"),
    ip: text("ip"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_user_idx").on(t.userId), index("sessions_expires_idx").on(t.expiresAt)],
);

// ---------- Secrets, settings, audit ----------
export const secrets = pgTable("secrets", {
  id: id(),
  name: text("name").notNull().unique(), // e.g. ANTHROPIC_API_KEY
  description: text("description"),
  valueEnc: text("value_enc").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: updatedAt(),
});

export const auditLog = pgTable(
  "audit_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    actorType: text("actor_type").notNull(), // user | agent | system | telegram
    actorId: text("actor_id"),
    action: text("action").notNull(), // e.g. auth.login, secret.update
    target: text("target"),
    ip: text("ip"),
    details: jsonb("details").notNull().default({}),
  },
  (t) => [index("audit_at_idx").on(t.at), index("audit_action_idx").on(t.action)],
);

// ---------- Projects ----------
export const projects = pgTable("projects", {
  id: id(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  objective: text("objective").notNull().default(""),
  context: text("context").notNull().default(""), // owner-maintained context notes
  status: projectStatus("status").notNull().default("active"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const projectFiles = pgTable(
  "project_files",
  {
    id: id(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    storagePath: text("storage_path").notNull(),
    sha256: text("sha256").notNull(),
    extractedText: text("extracted_text"),
    ingestedAt: timestamp("ingested_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("project_files_project_idx").on(t.projectId)],
);

// ---------- Agents & tools ----------
export const agents = pgTable("agents", {
  id: id(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull(), // what the planner reads to choose agents
  instructions: text("instructions").notNull(), // system prompt
  modelProvider: text("model_provider").notNull().default("claude-code"), // claude-code (Claude plan) | anthropic (API key)
  modelId: text("model_id").notNull(),
  effort: text("effort").notNull().default("medium"),
  permissionLevel: permissionLevel("permission_level").notNull().default("standard"),
  maxTurns: integer("max_turns").notNull().default(25),
  maxCostUsd: numeric("max_cost_usd", { precision: 10, scale: 4 }).notNull().default("2.0000"),
  timeoutSec: integer("timeout_sec").notNull().default(900),
  outputSchema: jsonb("output_schema"),
  isOrchestrator: boolean("is_orchestrator").notNull().default(false),
  isBuiltin: boolean("is_builtin").notNull().default(false),
  enabled: boolean("enabled").notNull().default(true),
  version: integer("version").notNull().default(1),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const tools = pgTable("tools", {
  name: text("name").primaryKey(), // "web_fetch", "mcp.github.create_issue"
  source: text("source").notNull(), // "builtin" | "mcp:<server>"
  description: text("description").notNull(),
  inputSchema: jsonb("input_schema").notNull(),
  risk: toolRisk("risk").notNull(),
  defaultPolicy: toolPolicy("default_policy").notNull(),
  approvalFloor: boolean("approval_floor").notNull().default(false), // owner-mandated approval
  enabled: boolean("enabled").notNull().default(true),
  status: text("status").notNull().default("unknown"), // ok | error | unknown
  lastError: text("last_error"),
  updatedAt: updatedAt(),
});

export const agentToolGrants = pgTable(
  "agent_tool_grants",
  {
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    toolName: text("tool_name").notNull(), // may be a pattern like "mcp.github.*"
    policy: toolPolicy("policy").notNull(),
    scope: jsonb("scope").notNull().default({}), // e.g. { allowedDomains: [...], paths: [...] }
  },
  (t) => [primaryKey({ columns: [t.agentId, t.toolName] })],
);

export const projectAgents = pgTable(
  "project_agents",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.agentId] })],
);

export const mcpServers = pgTable("mcp_servers", {
  id: id(),
  name: text("name").notNull().unique(),
  transport: text("transport").notNull(), // stdio | http
  command: text("command"),
  args: jsonb("args").notNull().default([]),
  url: text("url"),
  envSecretRefs: jsonb("env_secret_refs").notNull().default({}), // { ENV_NAME: "SECRET_NAME" }
  headersSecretRefs: jsonb("headers_secret_refs").notNull().default({}),
  enabled: boolean("enabled").notNull().default(true),
  allowedAgents: jsonb("allowed_agents").notNull().default([]), // [] = none until granted
  status: text("status").notNull().default("unknown"),
  lastError: text("last_error"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------- Conversations ----------
export const conversations = pgTable("conversations", {
  id: id(),
  title: text("title").notNull().default("New conversation"),
  channel: text("channel").notNull().default("dashboard"), // dashboard | telegram
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const messages = pgTable(
  "messages",
  {
    id: id(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    role: messageRole("role").notNull(),
    content: text("content").notNull(),
    taskId: uuid("task_id"),
    metadata: jsonb("metadata").notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("messages_conversation_idx").on(t.conversationId, t.createdAt)],
);

// ---------- Tasks & orchestration ----------
export const tasks = pgTable(
  "tasks",
  {
    id: id(),
    title: text("title").notNull(),
    goal: text("goal").notNull(),
    status: taskStatus("status").notNull().default("queued"),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    conversationId: uuid("conversation_id").references(() => conversations.id, { onDelete: "set null" }),
    parentTaskId: uuid("parent_task_id"),
    scheduleId: uuid("schedule_id"),
    plan: jsonb("plan"),
    reviewRounds: integer("review_rounds").notNull().default(0),
    finalReport: text("final_report"),
    error: text("error"),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("tasks_status_idx").on(t.status), index("tasks_project_idx").on(t.projectId)],
);

export const taskSteps = pgTable(
  "task_steps",
  {
    id: id(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    key: text("key").notNull(), // plan-local id, e.g. "research_market"
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "set null" }),
    agentSlug: text("agent_slug").notNull(),
    instruction: text("instruction").notNull(),
    expectedOutput: text("expected_output"),
    dependsOn: jsonb("depends_on").$type<string[]>().notNull().default([]),
    status: stepStatus("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    timeoutSec: integer("timeout_sec").notNull().default(900),
    result: jsonb("result"),
    summary: text("summary"),
    error: text("error"),
    loopState: jsonb("loop_state"), // persisted transcript for pause/resume
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("task_steps_task_idx").on(t.taskId),
    uniqueIndex("task_steps_task_key_uq").on(t.taskId, t.key),
    index("task_steps_status_idx").on(t.status),
  ],
);

export const taskBoard = pgTable(
  "task_board",
  {
    id: id(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    authorAgentSlug: text("author_agent_slug").notNull(),
    content: text("content").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("task_board_task_idx").on(t.taskId)],
);

export const agentRuns = pgTable(
  "agent_runs",
  {
    id: id(),
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "set null" }),
    agentSlug: text("agent_slug").notNull(),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    stepId: uuid("step_id").references(() => taskSteps.id, { onDelete: "cascade" }),
    purpose: text("purpose").notNull(), // step | plan | review | chat | consult | memory
    modelProvider: text("model_provider").notNull(),
    modelId: text("model_id").notNull(),
    status: text("status").notNull().default("running"),
    turns: integer("turns").notNull().default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
    reasoningSummary: text("reasoning_summary"),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [index("agent_runs_agent_idx").on(t.agentSlug, t.startedAt), index("agent_runs_task_idx").on(t.taskId)],
);

export const toolCalls = pgTable(
  "tool_calls",
  {
    id: id(),
    runId: uuid("run_id").references(() => agentRuns.id, { onDelete: "cascade" }),
    taskId: uuid("task_id"),
    agentSlug: text("agent_slug").notNull(),
    toolName: text("tool_name").notNull(),
    input: jsonb("input").notNull(), // redacted
    output: text("output"), // redacted + truncated
    status: text("status").notNull(), // ok | error | denied | awaiting_approval
    approvalId: uuid("approval_id"),
    durationMs: integer("duration_ms"),
    createdAt: createdAt(),
  },
  (t) => [index("tool_calls_run_idx").on(t.runId), index("tool_calls_tool_idx").on(t.toolName)],
);

export const approvals = pgTable(
  "approvals",
  {
    id: id(),
    status: approvalStatus("status").notNull().default("pending"),
    kind: text("kind").notNull(), // tool_call | proposed_action | plan
    title: text("title").notNull(),
    description: text("description").notNull(),
    payload: jsonb("payload").notNull(), // exact action to perform (redacted for display)
    risk: toolRisk("risk").notNull(),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    stepId: uuid("step_id").references(() => taskSteps.id, { onDelete: "cascade" }),
    agentSlug: text("agent_slug"),
    decidedBy: text("decided_by"),
    decidedVia: text("decided_via"), // dashboard | telegram
    decisionNote: text("decision_note"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("approvals_status_idx").on(t.status)],
);

// ---------- Memory ----------
export const memories = pgTable(
  "memories",
  {
    id: id(),
    scope: memoryScope("scope").notNull(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "cascade" }),
    kind: memoryKind("kind").notNull(),
    title: text("title"),
    content: text("content").notNull(),
    contentHash: text("content_hash").notNull(),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIM }),
    embeddingModel: text("embedding_model"),
    importance: integer("importance").notNull().default(3), // 1..5
    pinned: boolean("pinned").notNull().default(false),
    source: jsonb("source").notNull().default({}), // { taskId, stepId, fileId, conversationId, by }
    accessCount: integer("access_count").notNull().default(0),
    lastAccessedAt: timestamp("last_accessed_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    supersededBy: uuid("superseded_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("memories_scope_idx").on(t.scope, t.projectId, t.agentId),
    index("memories_hash_idx").on(t.contentHash),
    index("memories_embedding_idx").using("hnsw", t.embedding.op("vector_cosine_ops")),
    index("memories_fts_idx").using("gin", sql`to_tsvector('simple', ${t.content})`),
  ],
);

// ---------- Autonomy ----------
export const schedules = pgTable("schedules", {
  id: id(),
  name: text("name").notNull(),
  cron: text("cron").notNull(),
  timezone: text("timezone").notNull().default("Europe/Bucharest"),
  prompt: text("prompt").notNull(), // the task goal to run
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
  notifyChannels: jsonb("notify_channels").$type<string[]>().notNull().default(["dashboard"]),
  maxCostUsd: numeric("max_cost_usd", { precision: 10, scale: 4 }).notNull().default("1.0000"),
  enabled: boolean("enabled").notNull().default(true),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  lastTaskId: uuid("last_task_id"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const triggers = pgTable("triggers", {
  id: id(),
  name: text("name").notNull(),
  type: text("type").notNull(), // webhook | telegram_command | task_completed
  config: jsonb("config").notNull().default({}),
  secretHashEnc: text("secret_hash_enc"),
  prompt: text("prompt").notNull(),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
  enabled: boolean("enabled").notNull().default(true),
  lastFiredAt: timestamp("last_fired_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    channel: text("channel").notNull(), // dashboard | telegram
    title: text("title").notNull(),
    body: text("body").notNull(),
    link: text("link"),
    status: text("status").notNull().default("pending"), // pending | sent | failed | read
    error: text("error"),
    createdAt: createdAt(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (t) => [index("notifications_status_idx").on(t.status)],
);

// ---------- Events & usage ----------
export const events = pgTable(
  "events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    type: text("type").notNull(), // task.updated, step.updated, agent.activity, approval.created ...
    taskId: uuid("task_id"),
    payload: jsonb("payload").notNull().default({}),
  },
  (t) => [index("events_task_idx").on(t.taskId), index("events_at_idx").on(t.at)],
);

export const usage = pgTable(
  "usage",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    provider: text("provider").notNull(),
    modelId: text("model_id").notNull(),
    agentSlug: text("agent_slug"),
    taskId: uuid("task_id"),
    projectId: uuid("project_id"),
    runId: uuid("run_id"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
  },
  (t) => [index("usage_at_idx").on(t.at), index("usage_model_idx").on(t.modelId)],
);
