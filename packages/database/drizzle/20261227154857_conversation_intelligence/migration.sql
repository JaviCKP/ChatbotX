CREATE TYPE "conversationIntelligenceReasoning" AS ENUM('none', 'low', 'medium', 'high');--> statement-breakpoint
CREATE TYPE "conversationIntelligenceJobState" AS ENUM('pending', 'running', 'completed', 'failed', 'disabled', 'invalidated');--> statement-breakpoint
CREATE TYPE "conversationIntelligenceReason" AS ENUM('disabled', 'empty', 'sourceUnavailable', 'modelUnavailable', 'quotaExceeded', 'attemptBudgetExhausted', 'invalidOutput', 'providerError', 'recoveryPending', 'conflict');--> statement-breakpoint
CREATE TABLE "ConversationIntelligenceSetting" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"enabledAt" timestamp(6) with time zone,
	"activationVersion" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"idleSeconds" integer DEFAULT 600 NOT NULL,
	"intents" jsonb NOT NULL,
	"intentDefaultsVersion" integer DEFAULT 1 NOT NULL,
	"orderedModels" jsonb NOT NULL,
	"reasoning" "conversationIntelligenceReasoning" DEFAULT 'low'::"conversationIntelligenceReasoning" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ConversationEpisode" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"conversationId" bigint NOT NULL,
	"contactId" bigint NOT NULL,
	"inboxId" bigint NOT NULL,
	"activationVersion" integer NOT NULL,
	"activationStartedAt" timestamp(6) with time zone NOT NULL,
	"startedAt" timestamp(6) with time zone NOT NULL,
	"lastEligibleAt" timestamp(6) with time zone NOT NULL,
	"closedAt" timestamp(6) with time zone,
	"closeReason" text,
	"sourceRevision" integer DEFAULT 1 NOT NULL,
	"settingsVersion" integer NOT NULL,
	"eligibleMessageCount" integer DEFAULT 0 NOT NULL,
	"sources" jsonb NOT NULL,
	"autoDueAt" timestamp(6) with time zone NOT NULL,
	"dueAt" timestamp(6) with time zone NOT NULL,
	"jobState" "conversationIntelligenceJobState" DEFAULT 'pending'::"conversationIntelligenceJobState" NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"processingSnapshot" jsonb,
	"manualRequest" jsonb,
	"latestAnalysisId" bigint,
	"errorCode" "conversationIntelligenceReason"
);
--> statement-breakpoint
CREATE TABLE "ConversationAnalysis" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"episodeId" bigint NOT NULL,
	"sourceRevision" integer NOT NULL,
	"settingsVersion" integer NOT NULL,
	"versionNo" integer NOT NULL,
	"schemaVersion" integer DEFAULT 1 NOT NULL,
	"promptVersion" integer DEFAULT 1 NOT NULL,
	"contentLanguage" text NOT NULL,
	"output" jsonb NOT NULL,
	"sources" jsonb NOT NULL,
	"coverage" jsonb NOT NULL,
	"model" text NOT NULL,
	"triggerOrigin" text NOT NULL,
	"requestedBy" text,
	"operationId" text NOT NULL,
	"usage" jsonb NOT NULL,
	"analyzedAt" timestamp(6) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ConversationIntelligenceSetting_workspaceId_key" ON "ConversationIntelligenceSetting" ("workspaceId");--> statement-breakpoint
CREATE INDEX "ConversationEpisode_workspaceId_idx" ON "ConversationEpisode" ("workspaceId");--> statement-breakpoint
CREATE INDEX "ConversationEpisode_conversationId_idx" ON "ConversationEpisode" ("conversationId","startedAt","id");--> statement-breakpoint
CREATE INDEX "ConversationEpisode_contactId_idx" ON "ConversationEpisode" ("contactId");--> statement-breakpoint
CREATE INDEX "ConversationEpisode_inboxId_idx" ON "ConversationEpisode" ("inboxId");--> statement-breakpoint
CREATE INDEX "ConversationEpisode_dueAt_idx" ON "ConversationEpisode" ("jobState","dueAt","id");--> statement-breakpoint
CREATE UNIQUE INDEX "ConversationEpisode_open_key" ON "ConversationEpisode" ("workspaceId","conversationId") WHERE "closedAt" IS NULL;--> statement-breakpoint
CREATE INDEX "ConversationAnalysis_workspaceId_idx" ON "ConversationAnalysis" ("workspaceId","analyzedAt");--> statement-breakpoint
CREATE INDEX "ConversationAnalysis_episodeId_idx" ON "ConversationAnalysis" ("episodeId");--> statement-breakpoint
CREATE UNIQUE INDEX "ConversationAnalysis_tuple_key" ON "ConversationAnalysis" ("workspaceId","episodeId","sourceRevision","settingsVersion");--> statement-breakpoint
CREATE UNIQUE INDEX "ConversationAnalysis_version_key" ON "ConversationAnalysis" ("episodeId","versionNo");--> statement-breakpoint
ALTER TABLE "ConversationIntelligenceSetting" ADD CONSTRAINT "ConversationIntelligenceSetting_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ConversationEpisode" ADD CONSTRAINT "ConversationEpisode_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ConversationEpisode" ADD CONSTRAINT "ConversationEpisode_conversationId_Conversation_id_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ConversationEpisode" ADD CONSTRAINT "ConversationEpisode_contactId_Contact_id_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ConversationEpisode" ADD CONSTRAINT "ConversationEpisode_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ConversationAnalysis" ADD CONSTRAINT "ConversationAnalysis_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ConversationAnalysis" ADD CONSTRAINT "ConversationAnalysis_episodeId_ConversationEpisode_id_fkey" FOREIGN KEY ("episodeId") REFERENCES "ConversationEpisode"("id") ON DELETE CASCADE;