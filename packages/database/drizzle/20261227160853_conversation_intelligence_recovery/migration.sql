ALTER TABLE "ConversationIntelligenceSetting" ADD COLUMN "recoveryCursor" jsonb;--> statement-breakpoint
ALTER TABLE "ConversationIntelligenceSetting" ADD COLUMN "retentionCursor" bigint;--> statement-breakpoint
ALTER TABLE "ConversationIntelligenceSetting" ADD COLUMN "reconciledAt" timestamp(6) with time zone;