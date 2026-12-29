ALTER TABLE "CustomerCommitment" ADD CONSTRAINT "CustomerCommitment_version_positive" CHECK ("version" > 0);--> statement-breakpoint
ALTER TABLE "CustomerCommitment" ADD CONSTRAINT "CustomerCommitment_verified_at" CHECK (("state" = 'VERIFIED') = ("verifiedAt" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "CustomerIssueEvent" ADD CONSTRAINT "CustomerIssueEvent_source_required" CHECK ("issueId" IS NOT NULL OR ("type" = 'VERIFY' AND "commitmentId" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "CustomerIssue" ADD CONSTRAINT "CustomerIssue_version_positive" CHECK ("version" > 0);--> statement-breakpoint
ALTER TABLE "CustomerIssue" ADD CONSTRAINT "CustomerIssue_not_self_alias" CHECK ("canonicalId" IS NULL OR "canonicalId" <> "id");--> statement-breakpoint
ALTER TABLE "CustomerIssueOccurrence" ADD CONSTRAINT "CustomerIssueOccurrence_version_positive" CHECK ("reviewVersion" > 0);