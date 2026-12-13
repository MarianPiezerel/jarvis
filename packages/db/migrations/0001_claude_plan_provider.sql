ALTER TABLE "agents" ALTER COLUMN "model_provider" SET DEFAULT 'claude-code';--> statement-breakpoint
UPDATE "agents" SET "model_provider" = 'claude-code' WHERE "is_builtin" = true AND "model_provider" = 'anthropic';
