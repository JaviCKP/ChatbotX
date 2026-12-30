-- Validates the CustomerCommitment analysisId FK that commitment_analysis_set_null
-- added NOT VALID. A separate migration so the validation scan runs under
-- SHARE UPDATE EXCLUSIVE, which blocks neither reads nor writes, instead of the
-- ACCESS EXCLUSIVE lock the ADD CONSTRAINT took. Re-runnable.
ALTER TABLE "CustomerCommitment" VALIDATE CONSTRAINT "CustomerCommitment_analysisId_ConversationAnalysis_id_fkey";
