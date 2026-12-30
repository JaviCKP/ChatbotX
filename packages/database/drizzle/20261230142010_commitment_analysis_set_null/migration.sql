-- A handled commitment outlives its source analysis: the FK becomes SET NULL.
-- Added NOT VALID so this ALTER does not scan the table under its strong lock;
-- 20261230144311_commitment_analysis_set_null_validate validates it separately.
ALTER TABLE "CustomerCommitment" ALTER COLUMN "analysisId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "CustomerCommitment" DROP CONSTRAINT "CustomerCommitment_analysisId_ConversationAnalysis_id_fkey", ADD CONSTRAINT "CustomerCommitment_analysisId_ConversationAnalysis_id_fkey" FOREIGN KEY ("analysisId") REFERENCES "ConversationAnalysis"("id") ON DELETE SET NULL NOT VALID;
