CREATE TYPE "customerCommitmentState" AS ENUM('PENDING', 'VERIFIED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "customerIssueEventType" AS ENUM('DETECTED', 'CORRECT', 'REOPEN', 'MERGE', 'SPLIT', 'MOVE', 'REVIEW', 'VERIFY');--> statement-breakpoint
CREATE TYPE "customerIssueOutcome" AS ENUM('RESOLVED', 'PARTIALLY_RESOLVED', 'UNRESOLVED', 'WAITING_CUSTOMER', 'WAITING_BUSINESS', 'ABANDONED', 'UNKNOWN');--> statement-breakpoint
CREATE TYPE "customerIssuePriority" AS ENUM('URGENT', 'HIGH', 'MEDIUM', 'LOW', 'NONE');--> statement-breakpoint
CREATE TYPE "customerIssueState" AS ENUM('OPEN', 'CLOSED');--> statement-breakpoint
CREATE TABLE "CustomerCommitment" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"issueId" bigint,
	"episodeId" bigint NOT NULL,
	"analysisId" bigint NOT NULL,
	"candidateKey" text NOT NULL,
	"description" text NOT NULL,
	"responsibleParty" text,
	"dueAt" timestamp(6) with time zone,
	"refs" jsonb NOT NULL,
	"state" "customerCommitmentState" DEFAULT 'PENDING'::"customerCommitmentState" NOT NULL,
	"verifiedAt" timestamp(6) with time zone,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "CustomerIssueEvent" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"issueId" bigint,
	"commitmentId" bigint,
	"type" "customerIssueEventType" NOT NULL,
	"operationId" text NOT NULL,
	"actor" text NOT NULL,
	"reason" text NOT NULL,
	"payload" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "CustomerIssue" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"contactId" bigint NOT NULL,
	"inboxId" bigint NOT NULL,
	"title" text NOT NULL,
	"intent" text NOT NULL,
	"businessKey" text,
	"canonicalId" bigint,
	"state" "customerIssueState" DEFAULT 'OPEN'::"customerIssueState" NOT NULL,
	"outcome" "customerIssueOutcome" DEFAULT 'UNKNOWN'::"customerIssueOutcome" NOT NULL,
	"priority" "customerIssuePriority" DEFAULT 'NONE'::"customerIssuePriority" NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"firstReportedAt" timestamp(6) with time zone NOT NULL,
	"firstResolvedAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE TABLE "CustomerIssueOccurrence" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"issueId" bigint NOT NULL,
	"episodeId" bigint NOT NULL,
	"analysisId" bigint NOT NULL,
	"candidateKey" text NOT NULL,
	"refs" jsonb NOT NULL,
	"outcome" "customerIssueOutcome" NOT NULL,
	"priority" "customerIssuePriority" NOT NULL,
	"proposedIssueId" bigint,
	"reviewVersion" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ConversationAnalysis" ADD COLUMN "details" jsonb;--> statement-breakpoint
CREATE INDEX "CustomerCommitment_workspaceId_idx" ON "CustomerCommitment" ("workspaceId");--> statement-breakpoint
CREATE INDEX "CustomerCommitment_issueId_idx" ON "CustomerCommitment" ("issueId");--> statement-breakpoint
CREATE INDEX "CustomerCommitment_episodeId_idx" ON "CustomerCommitment" ("episodeId");--> statement-breakpoint
CREATE INDEX "CustomerCommitment_analysisId_idx" ON "CustomerCommitment" ("analysisId");--> statement-breakpoint
CREATE UNIQUE INDEX "CustomerCommitment_candidate_key" ON "CustomerCommitment" ("episodeId","candidateKey");--> statement-breakpoint
CREATE INDEX "CustomerIssueEvent_workspaceId_idx" ON "CustomerIssueEvent" ("workspaceId");--> statement-breakpoint
CREATE INDEX "CustomerIssueEvent_issueId_idx" ON "CustomerIssueEvent" ("issueId");--> statement-breakpoint
CREATE INDEX "CustomerIssueEvent_commitmentId_idx" ON "CustomerIssueEvent" ("commitmentId");--> statement-breakpoint
CREATE UNIQUE INDEX "CustomerIssueEvent_operation_key" ON "CustomerIssueEvent" ("workspaceId","operationId");--> statement-breakpoint
CREATE INDEX "CustomerIssue_workspaceId_idx" ON "CustomerIssue" ("workspaceId");--> statement-breakpoint
CREATE INDEX "CustomerIssue_contactId_idx" ON "CustomerIssue" ("contactId");--> statement-breakpoint
CREATE INDEX "CustomerIssue_inboxId_idx" ON "CustomerIssue" ("inboxId");--> statement-breakpoint
CREATE INDEX "CustomerIssue_canonicalId_idx" ON "CustomerIssue" ("canonicalId");--> statement-breakpoint
CREATE INDEX "CustomerIssueOccurrence_workspaceId_idx" ON "CustomerIssueOccurrence" ("workspaceId");--> statement-breakpoint
CREATE INDEX "CustomerIssueOccurrence_issueId_idx" ON "CustomerIssueOccurrence" ("issueId");--> statement-breakpoint
CREATE INDEX "CustomerIssueOccurrence_episodeId_idx" ON "CustomerIssueOccurrence" ("episodeId");--> statement-breakpoint
CREATE INDEX "CustomerIssueOccurrence_analysisId_idx" ON "CustomerIssueOccurrence" ("analysisId");--> statement-breakpoint
CREATE INDEX "CustomerIssueOccurrence_proposedIssueId_idx" ON "CustomerIssueOccurrence" ("proposedIssueId");--> statement-breakpoint
CREATE UNIQUE INDEX "CustomerIssueOccurrence_candidate_key" ON "CustomerIssueOccurrence" ("episodeId","candidateKey");--> statement-breakpoint
ALTER TABLE "CustomerCommitment" ADD CONSTRAINT "CustomerCommitment_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerCommitment" ADD CONSTRAINT "CustomerCommitment_issueId_CustomerIssue_id_fkey" FOREIGN KEY ("issueId") REFERENCES "CustomerIssue"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerCommitment" ADD CONSTRAINT "CustomerCommitment_episodeId_ConversationEpisode_id_fkey" FOREIGN KEY ("episodeId") REFERENCES "ConversationEpisode"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerCommitment" ADD CONSTRAINT "CustomerCommitment_analysisId_ConversationAnalysis_id_fkey" FOREIGN KEY ("analysisId") REFERENCES "ConversationAnalysis"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssueEvent" ADD CONSTRAINT "CustomerIssueEvent_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssueEvent" ADD CONSTRAINT "CustomerIssueEvent_issueId_CustomerIssue_id_fkey" FOREIGN KEY ("issueId") REFERENCES "CustomerIssue"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssueEvent" ADD CONSTRAINT "CustomerIssueEvent_commitmentId_CustomerCommitment_id_fkey" FOREIGN KEY ("commitmentId") REFERENCES "CustomerCommitment"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssue" ADD CONSTRAINT "CustomerIssue_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssue" ADD CONSTRAINT "CustomerIssue_contactId_Contact_id_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssue" ADD CONSTRAINT "CustomerIssue_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssueOccurrence" ADD CONSTRAINT "CustomerIssueOccurrence_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssueOccurrence" ADD CONSTRAINT "CustomerIssueOccurrence_issueId_CustomerIssue_id_fkey" FOREIGN KEY ("issueId") REFERENCES "CustomerIssue"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssueOccurrence" ADD CONSTRAINT "CustomerIssueOccurrence_episodeId_ConversationEpisode_id_fkey" FOREIGN KEY ("episodeId") REFERENCES "ConversationEpisode"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssueOccurrence" ADD CONSTRAINT "CustomerIssueOccurrence_analysisId_ConversationAnalysis_id_fkey" FOREIGN KEY ("analysisId") REFERENCES "ConversationAnalysis"("id") ON DELETE CASCADE;