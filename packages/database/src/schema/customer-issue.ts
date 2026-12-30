import { sql } from "drizzle-orm"
import {
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  intelligenceOutcome,
  intelligencePriority,
} from "../partials/conversation-intelligence"
import {
  customerCommitmentState,
  customerIssueEventType,
  customerIssueState,
} from "../partials/customer-issue"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { contactModel } from "./contact"
import { conversationAnalysisModel } from "./conversation-analysis"
import { conversationEpisodeModel } from "./conversation-episode"
import { inboxModel } from "./inbox"
import { workspaceModel } from "./workspace"
export const issueStateEnum = pgEnum(
  "customerIssueState",
  customerIssueState.options as [
    (typeof customerIssueState.options)[number],
    ...(typeof customerIssueState.options)[number][],
  ],
)
export const issueOutcomeEnum = pgEnum(
  "customerIssueOutcome",
  intelligenceOutcome.options as [
    (typeof intelligenceOutcome.options)[number],
    ...(typeof intelligenceOutcome.options)[number][],
  ],
)
export const issuePriorityEnum = pgEnum(
  "customerIssuePriority",
  intelligencePriority.options as [
    (typeof intelligencePriority.options)[number],
    ...(typeof intelligencePriority.options)[number][],
  ],
)
export const commitmentStateEnum = pgEnum(
  "customerCommitmentState",
  customerCommitmentState.options as [
    (typeof customerCommitmentState.options)[number],
    ...(typeof customerCommitmentState.options)[number][],
  ],
)
export const issueEventEnum = pgEnum(
  "customerIssueEventType",
  customerIssueEventType.options as [
    (typeof customerIssueEventType.options)[number],
    ...(typeof customerIssueEventType.options)[number][],
  ],
)

export const customerIssueModel = pgTable(
  "CustomerIssue",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, { onDelete: "cascade" }),
    contactId: bigintAsString()
      .notNull()
      .references(() => contactModel.id, { onDelete: "cascade" }),
    inboxId: bigintAsString()
      .notNull()
      .references(() => inboxModel.id, { onDelete: "cascade" }),
    title: text().notNull(),
    intent: text().notNull(),
    businessKey: text(),
    canonicalId: bigintAsString(),
    state: issueStateEnum().notNull().default("OPEN"),
    outcome: issueOutcomeEnum().notNull().default("UNKNOWN"),
    priority: issuePriorityEnum().notNull().default("NONE"),
    version: integer().notNull().default(1),
    firstReportedAt: timestamp(timestampConfig).notNull(),
    firstResolvedAt: timestamp(timestampConfig),
  },
  (table) => [
    check("CustomerIssue_version_positive", sql`${table.version} > 0`),
    check(
      "CustomerIssue_not_self_alias",
      sql`${table.canonicalId} IS NULL OR ${table.canonicalId} <> ${table.id}`,
    ),
    index("CustomerIssue_workspaceId_idx").on(table.workspaceId),
    index("CustomerIssue_contactId_idx").on(table.contactId),
    index("CustomerIssue_inboxId_idx").on(table.inboxId),
    index("CustomerIssue_canonicalId_idx").on(table.canonicalId),
  ],
)

export const customerIssueOccurrenceModel = pgTable(
  "CustomerIssueOccurrence",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, { onDelete: "cascade" }),
    issueId: bigintAsString()
      .notNull()
      .references(() => customerIssueModel.id, { onDelete: "cascade" }),
    episodeId: bigintAsString()
      .notNull()
      .references(() => conversationEpisodeModel.id, { onDelete: "cascade" }),
    analysisId: bigintAsString()
      .notNull()
      .references(() => conversationAnalysisModel.id, { onDelete: "cascade" }),
    candidateKey: text().notNull(),
    refs: jsonb().$type<string[]>().notNull(),
    outcome: issueOutcomeEnum().notNull(),
    priority: issuePriorityEnum().notNull(),
    proposedIssueId: bigintAsString(),
    reviewVersion: integer().notNull().default(1),
  },
  (table) => [
    check(
      "CustomerIssueOccurrence_version_positive",
      sql`${table.reviewVersion} > 0`,
    ),
    index("CustomerIssueOccurrence_workspaceId_idx").on(table.workspaceId),
    index("CustomerIssueOccurrence_issueId_idx").on(table.issueId),
    index("CustomerIssueOccurrence_episodeId_idx").on(table.episodeId),
    index("CustomerIssueOccurrence_analysisId_idx").on(table.analysisId),
    index("CustomerIssueOccurrence_proposedIssueId_idx").on(
      table.proposedIssueId,
    ),
    uniqueIndex("CustomerIssueOccurrence_candidate_key").on(
      table.episodeId,
      table.candidateKey,
    ),
  ],
)

export const customerCommitmentModel = pgTable(
  "CustomerCommitment",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, { onDelete: "cascade" }),
    issueId: bigintAsString().references(() => customerIssueModel.id, {
      onDelete: "cascade",
    }),
    episodeId: bigintAsString()
      .notNull()
      .references(() => conversationEpisodeModel.id, { onDelete: "cascade" }),
    // Null once the source analysis is removed: a handled (verified or
    // cancelled) commitment is a business fact and outlives its AI evidence.
    analysisId: bigintAsString().references(
      () => conversationAnalysisModel.id,
      {
        onDelete: "set null",
      },
    ),
    candidateKey: text().notNull(),
    description: text().notNull(),
    responsibleParty: text(),
    dueAt: timestamp(timestampConfig),
    refs: jsonb().$type<string[]>().notNull(),
    state: commitmentStateEnum().notNull().default("PENDING"),
    verifiedAt: timestamp(timestampConfig),
    version: integer().notNull().default(1),
  },
  (table) => [
    check("CustomerCommitment_version_positive", sql`${table.version} > 0`),
    check(
      "CustomerCommitment_verified_at",
      sql`(${table.state} = 'VERIFIED') = (${table.verifiedAt} IS NOT NULL)`,
    ),
    index("CustomerCommitment_workspaceId_idx").on(table.workspaceId),
    index("CustomerCommitment_issueId_idx").on(table.issueId),
    index("CustomerCommitment_episodeId_idx").on(table.episodeId),
    index("CustomerCommitment_analysisId_idx").on(table.analysisId),
    uniqueIndex("CustomerCommitment_candidate_key").on(
      table.episodeId,
      table.candidateKey,
    ),
  ],
)

export const customerIssueEventModel = pgTable(
  "CustomerIssueEvent",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, { onDelete: "cascade" }),
    issueId: bigintAsString().references(() => customerIssueModel.id, {
      onDelete: "cascade",
    }),
    commitmentId: bigintAsString().references(
      () => customerCommitmentModel.id,
      { onDelete: "cascade" },
    ),
    type: issueEventEnum().notNull(),
    operationId: text().notNull(),
    actor: text().notNull(),
    reason: text().notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
  },
  (table) => [
    check(
      "CustomerIssueEvent_source_required",
      sql`${table.issueId} IS NOT NULL OR (${table.type} = 'VERIFY' AND ${table.commitmentId} IS NOT NULL)`,
    ),
    index("CustomerIssueEvent_workspaceId_idx").on(table.workspaceId),
    index("CustomerIssueEvent_issueId_idx").on(table.issueId),
    index("CustomerIssueEvent_commitmentId_idx").on(table.commitmentId),
    uniqueIndex("CustomerIssueEvent_operation_key").on(
      table.workspaceId,
      table.operationId,
    ),
  ],
)
