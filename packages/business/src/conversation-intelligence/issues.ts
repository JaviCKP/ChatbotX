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
import { isSameJsonValue } from "../audit/diff"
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
      [...occurrences, ...commitments].flatMap((source) =>
        source.analysisId ? [source.analysisId] : [],
      ),
    )
    // A handled commitment whose analysis was removed is read through its episode.
    const retained = commitments.filter((item) => !item.analysisId)
    const episodes = retained.length
      ? await intelligence.readableEpisodes(
          input,
          [...new Set(retained.map((item) => item.episodeId))],
          tx,
        )
      : new Map<string, string>()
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
    const origin = (source: {
      analysisId: string | null
      episodeId: string
    }) => {
      if (!source.analysisId) {
        return episodes.get(source.episodeId) ?? null
      }
      const record = analyses.get(source.analysisId)
      return record?.episodeId === source.episodeId
        ? record.conversationId
        : null
    }
    const readable = (item: CustomerCommitmentModel) => {
      if (!origin(item)) {
        return false
      }
      if (!item.analysisId) {
        // Verified or cancelled before its source was removed: a business fact.
        return item.state !== "PENDING"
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
      await repository.outcomeSources(workspaceId, issue.id, tx),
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
          !isSameJsonValue(previous.payload.request, request) ||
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
          if (commitment.analysisId) {
            await intelligence.analysis({
              ...input,
              conversationId: origin.conversationId,
              analysisId: commitment.analysisId,
            })
          }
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
      let redirected = false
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
        const move = await this.move(input, request, source, tx)
        resultId = move.id
        redirected = move.redirected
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
            redirected,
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
      return { id: source.issue.id, redirected: false }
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
    const selectedIds = new Set(ids)
    const selected = source.occurrences.filter((item) =>
      selectedIds.has(item.id),
    )
    if (!selected.length || selected.length !== selectedIds.size) {
      throw intelligenceException("invalidOutput")
    }
    const all = selected.length === source.occurrences.length
    const commitmentIds = new Set(request.commitmentIds)
    const commitments =
      request.command === "MERGE"
        ? source.commitments
        : source.commitments.filter((item) => commitmentIds.has(item.id))
    const episodes = new Set(selected.map((item) => item.episodeId))
    if (
      request.command !== "MERGE" &&
      (commitments.length !== commitmentIds.size ||
        commitments.some((item) => !episodes.has(item.episodeId)))
    ) {
      throw intelligenceException("invalidOutput")
    }
    if (all && commitments.length !== source.commitments.length) {
      throw intelligenceException("selectCommitments")
    }
    let target: CustomerIssueModel
    if (request.command === "SPLIT") {
      if (all || !request.title || request.targetId) {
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
    const moved = await repository.moveSources(
      input.workspaceId,
      source.issue.id,
      target.id,
      [...selectedIds],
      commitments.map((item) => item.id),
      tx,
    )
    if (!moved) {
      throw intelligenceException("conflict", 409)
    }
    await this.aggregate(input.workspaceId, target, tx)
    if (all) {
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
    return { id: target.id, redirected: all }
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
      commitment.state !== "PENDING" ||
      !commitment.analysisId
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
