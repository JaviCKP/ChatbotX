import type { Transaction } from "@chatbotx.io/database/client"
import { type IssueCommand, issueCommand } from "@chatbotx.io/database/partials"
import {
  conversationIntelligenceRepository as core,
  customerIssueRepository as repository,
} from "@chatbotx.io/database/repositories"
import type {
  CustomerCommitmentModel,
  CustomerIssueModel,
} from "@chatbotx.io/database/types"
import { notFoundException } from "../errors"
import { intelligenceIssuesEnabled } from "./capabilities"
import { aggregateIssueOccurrences } from "./issue-outcome"
import {
  type IntelligenceScope,
  conversationIntelligenceService as intelligence,
  intelligenceException,
} from "./service"

export type IssueAccess = IntelligenceScope & {
  actor: string
  canEdit: boolean
  canVerify: boolean
}
const bounded = <T>(rows: T[]) => {
  if (rows.length > 500) {
    throw intelligenceException("tooManyOccurrences")
  }
  return rows
}
export function canonicalCommand(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalCommand).join(",")}]`
  }
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalCommand(item)}`)
      .join(",")}}`
  }
  return JSON.stringify(value) ?? "null"
}

class CustomerIssueService {
  private enabled() {
    if (!intelligenceIssuesEnabled()) {
      throw intelligenceException("unavailable", 503)
    }
  }

  private async readableSources(
    input: IntelligenceScope,
    occurrences: { analysisId: string }[],
    commitments: CustomerCommitmentModel[],
    tx?: Transaction,
  ) {
    const ids = new Set(
      [...occurrences, ...commitments].map((source) => source.analysisId),
    )
    const verifiedIds = commitments
      .filter((item) => item.state === "VERIFIED")
      .map((item) => item.id)
    const evidence = new Map<
      string,
      { analysisId: string; conversationId: string; referenceId: string }
    >()
    if (verifiedIds.length) {
      for (const event of await repository.verifications(
        input.workspaceId,
        verifiedIds,
        tx,
      )) {
        const request = issueCommand.safeParse(event.payload.request)
        if (
          event.commitmentId &&
          request.success &&
          request.data.evidence &&
          typeof event.payload.conversationId === "string"
        ) {
          evidence.set(event.commitmentId, {
            ...request.data.evidence,
            conversationId: event.payload.conversationId,
          })
          ids.add(request.data.evidence.analysisId)
        }
      }
    }
    const analyses = await intelligence.readableAnalyses(input, [...ids], tx)
    const origin = (source: { analysisId: string; episodeId: string }) => {
      const record = analyses.get(source.analysisId)
      return record?.episodeId === source.episodeId
        ? record.conversationId
        : null
    }
    const readable = (item: CustomerCommitmentModel) => {
      if (!origin(item)) {
        return false
      }
      if (item.state !== "VERIFIED") {
        return true
      }
      const ref = evidence.get(item.id)
      if (!ref) {
        return false
      }
      const record = analyses.get(ref.analysisId)
      return (
        record?.conversationId === ref.conversationId &&
        Number(ref.referenceId.slice(1)) <= record.sourceCount
      )
    }
    return { origin, readable }
  }

  private async check(input: IntelligenceScope, id: string, tx?: Transaction) {
    const conversation = await intelligence.assertAccess(input)
    const issue = await repository.get(input.workspaceId, id, tx)
    const episode = await core.current(
      input.workspaceId,
      input.conversationId,
      tx,
    )
    if (
      !(issue && episode) ||
      issue.contactId !== conversation.contactId ||
      issue.inboxId !== episode.inboxId
    ) {
      throw notFoundException("Issue not found")
    }
    const occurrences = bounded(
      await repository.occurrences(input.workspaceId, id, tx),
    )
    const commitments = bounded(
      await repository.issueCommitments(input.workspaceId, id, tx),
    )
    if (!(occurrences.length || commitments.length || issue.canonicalId)) {
      throw notFoundException("Issue source not found")
    }
    const { origin, readable } = await this.readableSources(
      input,
      occurrences,
      commitments,
      tx,
    )
    if (
      occurrences.some((item) => !origin(item)) ||
      commitments.some((item) => !readable(item))
    ) {
      throw notFoundException("Issue source not found")
    }
    return {
      issue,
      occurrences: occurrences.map((item) => ({
        ...item,
        conversationId: origin(item) ?? input.conversationId,
      })),
      commitments: commitments.map((item) => ({
        ...item,
        conversationId: origin(item) ?? input.conversationId,
      })),
    }
  }

  async list(
    input: IntelligenceScope & {
      before?: string
      commitmentsBefore?: string
      section?: "all" | "issues" | "commitments"
      sort?: "priority"
    },
  ) {
    this.enabled()
    await intelligence.assertAccess(input)
    const episode = await core.current(input.workspaceId, input.conversationId)
    if (!episode) {
      return {
        items: [],
        nextCursor: null,
        commitments: [],
        nextCommitmentsCursor: null,
      }
    }
    const rows =
      input.section === "commitments"
        ? []
        : await repository.list(
            input.workspaceId,
            episode.contactId,
            episode.inboxId,
            input.before,
            undefined,
            input.sort,
          )
    const page = rows.slice(0, 50)
    const grouped = page.length
      ? await repository.issueSources(
          input.workspaceId,
          page.map((item) => item.id),
        )
      : { occurrences: [], commitments: [] }
    const standalone =
      input.section === "issues"
        ? []
        : await repository.standaloneCommitments(
            input.workspaceId,
            episode.contactId,
            episode.inboxId,
            input.commitmentsBefore,
          )
    const promises = standalone.slice(0, 500)
    const occurrencesByIssue = Map.groupBy(
      grouped.occurrences,
      (item) => item.issueId,
    )
    const commitmentsByIssue = Map.groupBy(
      grouped.commitments,
      (item) => item.issueId,
    )
    // Check every bound before accepting a page returned with the overflow sentinel.
    for (const group of [
      ...occurrencesByIssue.values(),
      ...commitmentsByIssue.values(),
    ]) {
      if (group.length > 500) {
        throw intelligenceException("tooManyOccurrences")
      }
    }
    const { origin, readable } = await this.readableSources(
      input,
      grouped.occurrences,
      [...grouped.commitments, ...promises.map((row) => row.commitment)],
    )
    const items = page.flatMap((issue) => {
      const occurrences = occurrencesByIssue.get(issue.id) ?? []
      const linked = commitmentsByIssue.get(issue.id) ?? []
      if (
        !(
          (occurrences.length || linked.length) &&
          occurrences.every(origin) &&
          linked.every(readable)
        )
      ) {
        return []
      }
      return [{ ...issue, occurrenceCount: occurrences.length }]
    })
    const commitments = promises
      .filter(
        ({ commitment, conversationId }) =>
          origin(commitment) === conversationId && readable(commitment),
      )
      .map(({ commitment, conversationId }) => ({
        ...commitment,
        conversationId,
      }))
    return {
      items,
      commitments,
      nextCommitmentsCursor:
        standalone.length > 500
          ? (standalone[499]?.commitment.id ?? null)
          : null,
      nextCursor: rows.length > 50 ? (rows[49]?.id ?? null) : null,
    }
  }

  get(input: IntelligenceScope & { issueId: string }) {
    return this.resolveIssue(input, input.issueId)
  }

  private async resolveIssue(
    input: IntelligenceScope,
    issueId: string,
    tx?: Transaction,
  ) {
    this.enabled()
    const data = await this.check(input, issueId, tx)
    if (data.issue.canonicalId) {
      const canonical = await this.check(input, data.issue.canonicalId, tx)
      return { ...canonical, redirectedFrom: data.issue.id }
    }
    return { ...data, redirectedFrom: null }
  }

  async events(
    input: IntelligenceScope & { issueId: string; before?: string },
  ) {
    const { issue } = await this.get(input)
    const rows = await repository.events(
      input.workspaceId,
      issue.id,
      input.before,
    )
    return {
      items: rows
        .slice(0, 50)
        .map(({ id, createdAt, actor, reason, type }) => ({
          id,
          createdAt,
          actor,
          reason,
          type,
        })),
      nextCursor: rows.length > 50 ? (rows[49]?.id ?? null) : null,
    }
  }

  private async aggregate(
    workspaceId: string,
    issue: CustomerIssueModel,
    tx: Transaction,
  ) {
    const occurrences = bounded(
      await repository.occurrences(workspaceId, issue.id, tx),
    )
    const { outcome, priority, state } = aggregateIssueOccurrences(occurrences)
    return repository.update(
      workspaceId,
      issue.id,
      {
        outcome,
        priority,
        state,
        version: issue.version + 1,
        firstResolvedAt:
          issue.firstResolvedAt ?? (outcome === "RESOLVED" ? new Date() : null),
      },
      tx,
    )
  }

  async command(input: IssueAccess, raw: IssueCommand) {
    this.enabled()
    const request = issueCommand.parse(raw)
    if (!(request.command === "VERIFY" ? input.canVerify : input.canEdit)) {
      throw intelligenceException("forbidden", 403)
    }
    await intelligence.assertWritable(input.workspaceId)
    await intelligence.assertAccess(input)
    return core.locked(input.workspaceId, async (tx) => {
      const workspace = await core.workspace(input.workspaceId, tx)
      if (!workspace || workspace.scheduledDeletionAt) {
        throw intelligenceException("conflict", 409)
      }
      const previous = await repository.operation(
        input.workspaceId,
        request.operationId,
        tx,
      )
      if (previous) {
        if (
          previous.actor !== input.actor ||
          canonicalCommand(previous.payload.request) !==
            canonicalCommand(request) ||
          previous.payload.conversationId !== input.conversationId
        ) {
          throw intelligenceException("conflict", 409)
        }
        if (previous.issueId) {
          await this.resolveIssue(input, previous.issueId, tx)
        }
        if (previous.commitmentId) {
          const commitment = await repository.commitment(
            input.workspaceId,
            previous.commitmentId,
            tx,
          )
          if (!commitment) {
            throw notFoundException("Commitment not found")
          }
          const origin = await core.episode(
            input.workspaceId,
            commitment.episodeId,
            tx,
          )
          if (!origin) {
            throw notFoundException("Commitment source not found")
          }
          await intelligence.analysis({
            ...input,
            conversationId: origin.conversationId,
            analysisId: commitment.analysisId,
          })
          if (request.evidence) {
            await intelligence.evidence({ ...input, ...request.evidence })
          }
        }
        return {
          issueId: previous.issueId,
          commitmentId: previous.commitmentId,
          eventId: previous.id,
          reused: true,
        }
      }
      if (request.command === "VERIFY") {
        return this.verify(input, request, tx)
      }
      if (!request.issueId) {
        throw intelligenceException("invalidOutput")
      }
      const source = await this.check(input, request.issueId, tx)
      if (
        source.issue.canonicalId ||
        source.issue.version !== request.expectedVersion
      ) {
        throw intelligenceException("conflict", 409)
      }
      let resultId = source.issue.id
      if (request.command === "CORRECT" || request.command === "REOPEN") {
        let outcome = request.outcome ?? source.issue.outcome
        if (
          request.command === "REOPEN" &&
          (!request.outcome || request.outcome === "RESOLVED")
        ) {
          outcome = "WAITING_BUSINESS"
        }
        await repository.update(
          input.workspaceId,
          source.issue.id,
          {
            title: request.title ?? source.issue.title,
            outcome,
            priority: request.priority ?? source.issue.priority,
            state:
              request.command === "REOPEN"
                ? "OPEN"
                : (request.state ?? source.issue.state),
            version: source.issue.version + 1,
            firstResolvedAt:
              source.issue.firstResolvedAt ??
              (outcome === "RESOLVED" ? new Date() : null),
          },
          tx,
        )
      } else {
        resultId = await this.move(input, request, source, tx)
      }
      const resultingIssue = await repository.get(
        input.workspaceId,
        resultId,
        tx,
      )
      const event = await repository.event(
        {
          workspaceId: input.workspaceId,
          issueId: resultId,
          type: request.command,
          operationId: request.operationId,
          actor: input.actor,
          reason: request.reason,
          payload: {
            request,
            conversationId: input.conversationId,
            sourceId: source.issue.id,
            outcome: resultingIssue?.outcome,
            ...(request.command === "CORRECT"
              ? {
                  outcomeChanged:
                    source.issue.outcome !== resultingIssue?.outcome,
                }
              : {}),
          },
        },
        tx,
      )
      return {
        issueId: resultId,
        commitmentId: null,
        eventId: event.id,
        reused: false,
      }
    })
  }

  private async move(
    input: IssueAccess,
    request: IssueCommand,
    source: Awaited<ReturnType<CustomerIssueService["check"]>>,
    tx: Transaction,
  ) {
    if (request.command === "REVIEW" && request.acceptMatch === false) {
      const occurrence = source.occurrences.find(
        (item) => item.id === request.reviewId,
      )
      if (!occurrence?.proposedIssueId) {
        throw intelligenceException("conflict", 409)
      }
      await repository.updateOccurrence(
        input.workspaceId,
        occurrence.id,
        { proposedIssueId: null, reviewVersion: occurrence.reviewVersion + 1 },
        tx,
      )
      await repository.update(
        input.workspaceId,
        source.issue.id,
        { version: source.issue.version + 1 },
        tx,
      )
      return source.issue.id
    }
    let ids = request.occurrenceIds
    if (request.command === "MERGE") {
      ids = source.occurrences.map((item) => item.id)
    }
    if (request.command === "REVIEW") {
      const occurrence = source.occurrences.find(
        (item) => item.id === request.reviewId,
      )
      if (
        !occurrence ||
        occurrence.proposedIssueId !== request.targetId ||
        request.acceptMatch !== true
      ) {
        throw intelligenceException("conflict", 409)
      }
      ids = [occurrence.id]
    }
    if (
      !ids.length ||
      ids.some((id) => !source.occurrences.some((item) => item.id === id))
    ) {
      throw intelligenceException("invalidOutput")
    }
    const selected = source.occurrences.filter((item) => ids.includes(item.id))
    const commitments =
      request.command === "MERGE"
        ? source.commitments
        : source.commitments.filter((item) =>
            request.commitmentIds.includes(item.id),
          )
    if (
      request.command !== "MERGE" &&
      (commitments.length !== new Set(request.commitmentIds).size ||
        commitments.some(
          (item) =>
            !selected.some(
              (occurrence) => occurrence.episodeId === item.episodeId,
            ),
        ))
    ) {
      throw intelligenceException("invalidOutput")
    }
    if (
      selected.length === source.occurrences.length &&
      commitments.length !== source.commitments.length
    ) {
      throw intelligenceException("selectCommitments")
    }
    let target: CustomerIssueModel
    if (request.command === "SPLIT") {
      if (!request.title || request.targetId) {
        throw intelligenceException("invalidOutput")
      }
      target = await repository.insert(
        {
          workspaceId: input.workspaceId,
          contactId: source.issue.contactId,
          inboxId: source.issue.inboxId,
          title: request.title,
          intent: source.issue.intent,
          businessKey: source.issue.businessKey,
          firstReportedAt: source.issue.firstReportedAt,
          version: 1,
          state: "OPEN",
          outcome: "UNKNOWN",
          priority: "NONE",
        },
        tx,
      )
    } else {
      if (!request.targetId || request.targetId === source.issue.id) {
        throw intelligenceException("conflict", 409)
      }
      const targetData = await this.check(input, request.targetId, tx)
      target = targetData.issue
      if (
        target.canonicalId ||
        target.version !== request.targetVersion ||
        target.contactId !== source.issue.contactId ||
        target.inboxId !== source.issue.inboxId
      ) {
        throw intelligenceException("conflict", 409)
      }
      if (
        targetData.occurrences.length + selected.length > 500 ||
        targetData.commitments.length + commitments.length > 500
      ) {
        throw intelligenceException("tooManyOccurrences")
      }
    }
    for (const item of selected) {
      await repository.updateOccurrence(
        input.workspaceId,
        item.id,
        {
          issueId: target.id,
          proposedIssueId: null,
          reviewVersion: item.reviewVersion + 1,
        },
        tx,
      )
    }
    for (const item of commitments) {
      await repository.updateCommitment(
        input.workspaceId,
        item.id,
        { issueId: target.id, version: item.version + 1 },
        tx,
      )
    }
    await this.aggregate(input.workspaceId, target, tx)
    if (request.command === "MERGE") {
      await repository.redirectAliases(
        input.workspaceId,
        source.issue.id,
        target.id,
        tx,
      )
      await repository.update(
        input.workspaceId,
        source.issue.id,
        {
          canonicalId: target.id,
          state: "CLOSED",
          version: source.issue.version + 1,
        },
        tx,
      )
    } else {
      await this.aggregate(input.workspaceId, source.issue, tx)
    }
    return target.id
  }

  private async verify(
    input: IssueAccess,
    request: IssueCommand,
    tx: Transaction,
  ) {
    if (!(request.commitmentId && request.evidence)) {
      throw intelligenceException("invalidOutput")
    }
    const commitment = await repository.commitment(
      input.workspaceId,
      request.commitmentId,
      tx,
    )
    const episode = commitment
      ? await core.episode(input.workspaceId, commitment.episodeId, tx)
      : null
    if (!(commitment && episode)) {
      throw notFoundException("Commitment not found")
    }
    if (
      commitment.version !== request.expectedVersion ||
      commitment.state !== "PENDING"
    ) {
      throw intelligenceException("conflict", 409)
    }
    const current = await core.current(
      input.workspaceId,
      input.conversationId,
      tx,
    )
    if (
      !current ||
      current.contactId !== episode.contactId ||
      current.inboxId !== episode.inboxId
    ) {
      throw notFoundException("Commitment not found")
    }
    await intelligence.analysis({
      ...input,
      conversationId: episode.conversationId,
      analysisId: commitment.analysisId,
    })
    await intelligence.evidence({ ...input, ...request.evidence })
    await repository.updateCommitment(
      input.workspaceId,
      commitment.id,
      {
        state: "VERIFIED",
        verifiedAt: new Date(),
        version: commitment.version + 1,
      },
      tx,
    )
    const event = await repository.event(
      {
        workspaceId: input.workspaceId,
        issueId: commitment.issueId,
        commitmentId: commitment.id,
        type: "VERIFY",
        operationId: request.operationId,
        actor: input.actor,
        reason: request.reason,
        payload: { request, conversationId: input.conversationId },
      },
      tx,
    )
    return {
      issueId: commitment.issueId,
      commitmentId: commitment.id,
      eventId: event.id,
      reused: false,
    }
  }
}
export const customerIssueService = new CustomerIssueService()
