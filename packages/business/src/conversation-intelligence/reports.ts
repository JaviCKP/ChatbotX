import { issueCommand } from "@chatbotx.io/database/partials"
import { intelligenceReportRepository as repository } from "@chatbotx.io/database/repositories"
import { formatInTimeZone, fromZonedTime } from "date-fns-tz"
import {
  type ConversationMemberScope,
  conversationMemberScope,
} from "../conversation/member-scope"
import { percentChange } from "../percent-change"
import { workspaceService } from "../workspace/service"
import { intelligenceIssuesEnabled } from "./capabilities"
import { calculateIntelligenceReports } from "./report-calculation"
import {
  conversationIntelligenceService as intelligence,
  intelligenceException,
} from "./service"

const REFERENCE_INDEX = /^m([1-9][0-9]*)$/

export type IntelligenceReportInput = {
  workspaceId: string
  from: Date
  to: Date
  inboxIds?: string[]
  channels?: string[]
  scope?: ConversationMemberScope
}
export const intelligenceReports = {
  async get(input: IntelligenceReportInput) {
    if (!intelligenceIssuesEnabled()) {
      throw intelligenceException("unavailable", 503)
    }
    const duration = input.to.getTime() - input.from.getTime()
    if (!(duration > 0 && duration <= 91 * 86_400_000)) {
      throw intelligenceException("invalidRange")
    }
    const workspace = await workspaceService.findForAuth({
      id: input.workspaceId,
    })
    if (!workspace) {
      throw intelligenceException("forbidden", 403)
    }
    const timezone = workspace.timezone
    const wallTime = (value: Date) =>
      new Date(
        formatInTimeZone(value, timezone, "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'"),
      ).getTime()
    const calendarDuration = wallTime(input.to) - wallTime(input.from)
    if (!(calendarDuration > 0 && calendarDuration <= 90 * 86_400_000)) {
      throw intelligenceException("invalidRange")
    }
    const previousFrom = fromZonedTime(
      new Date(wallTime(input.from) - calendarDuration)
        .toISOString()
        .slice(0, -1),
      timezone,
    )
    const data = await repository.load({
      ...input,
      previousFrom,
      timezone,
      scope: conversationMemberScope.sqlWhere(input.scope),
    })
    if (!data) {
      throw intelligenceException("reportLimit")
    }
    const episodes = new Map(
      data.episodes.map((episode) => [episode.id, episode]),
    )
    const valid = new Set<string>()
    // Bound the live text set separately from the report's row limit.
    for (let start = 0; start < data.analyses.length; start += 50) {
      const chunk = data.analyses.slice(start, start + 50)
      const batch = await intelligence.sourceBatch(
        input.workspaceId,
        chunk.flatMap((row) => row.sources),
      )
      for (let offset = 0; offset < chunk.length; offset += 10) {
        await Promise.all(
          chunk.slice(offset, offset + 10).map(async (analysis) => {
            const episode = episodes.get(analysis.episodeId)
            if (
              episode &&
              (await intelligence.readSources(episode, analysis.sources, batch))
            ) {
              valid.add(analysis.id)
            }
          }),
        )
      }
    }
    data.analyses = data.analyses.filter((analysis) => valid.has(analysis.id))
    const verifications = new Map(
      data.events
        .filter((item) => item.type === "VERIFY")
        .map((item) => [item.commitmentId, item]),
    )
    const byAnalysis = new Map(data.analyses.map((item) => [item.id, item]))
    const verificationValid = new Set<string>()
    // A handled commitment whose analysis was removed stays a business fact.
    const sourceValid = (item: {
      analysisId: string | null
      state?: string
    }) =>
      item.analysisId ? valid.has(item.analysisId) : item.state !== "PENDING"
    for (const commitment of data.commitments) {
      if (commitment.state !== "VERIFIED" || !commitment.analysisId) {
        verificationValid.add(commitment.id)
        continue
      }
      const event = verifications.get(commitment.id)
      const parsed = issueCommand.shape.evidence.safeParse(
        event?.payload.request &&
          typeof event.payload.request === "object" &&
          "evidence" in event.payload.request
          ? event.payload.request.evidence
          : null,
      )
      const evidence = parsed.data
      const analysis = byAnalysis.get(evidence?.analysisId ?? "")
      const sourceIndex = evidence?.referenceId?.match(REFERENCE_INDEX)?.[1]
      if (
        analysis &&
        episodes.get(analysis.episodeId)?.conversationId ===
          event?.payload.conversationId &&
        sourceIndex &&
        analysis.sources[Number(sourceIndex) - 1]
      ) {
        verificationValid.add(commitment.id)
      }
    }
    const grouped = Map.groupBy(
      [...data.occurrences, ...data.commitments],
      (item) => item.issueId,
    )
    const issueIds = new Set(
      data.issues
        .filter((issue) => {
          const sources = grouped.get(issue.id) ?? []
          return (
            !!sources.length &&
            sources.every(
              (item) =>
                sourceValid(item) &&
                (!("state" in item) || verificationValid.has(item.id)),
            )
          )
        })
        .map((issue) => issue.id),
    )
    // Preserve aliases only when their canonical destination is fully readable.
    data.issues = data.issues.filter(
      (issue) =>
        issueIds.has(issue.id) ||
        (issue.canonicalId && issueIds.has(issue.canonicalId)),
    )
    const readableIds = new Set(data.issues.map((issue) => issue.id))
    data.occurrences = data.occurrences.filter(
      (item) => issueIds.has(item.issueId) && valid.has(item.analysisId),
    )
    data.commitments = data.commitments.filter(
      (item) =>
        verificationValid.has(item.id) &&
        sourceValid(item) &&
        (!item.issueId || issueIds.has(item.issueId)),
    )
    data.events = data.events.filter(
      (item) =>
        (!!item.issueId &&
          readableIds.has(item.issueId) &&
          (item.type !== "DETECTED" ||
            (typeof item.payload.analysisId === "string" &&
              valid.has(item.payload.analysisId)))) ||
        ((item.type === "MERGE" || item.payload?.redirected === true) &&
          item.createdAt >= input.to &&
          typeof item.payload.sourceId === "string" &&
          readableIds.has(item.payload.sourceId)),
    )
    const now = new Date()
    const cards = calculateIntelligenceReports(
      data,
      input.from,
      input.to,
      timezone,
      now,
    )
    const previous = calculateIntelligenceReports(
      data,
      previousFrom,
      input.from,
      timezone,
      now,
    )
    return {
      from: input.from,
      to: input.to,
      previousFrom,
      timezone,
      updatedAt: now,
      cards: cards.map((card) => {
        const prior =
          card.basis === "current"
            ? null
            : (previous.find((item) => item.id === card.id)?.value ?? null)
        return {
          ...card,
          previous: prior,
          changePercent:
            prior === null || card.value === null
              ? null
              : percentChange(card.value, prior),
        }
      }),
    }
  },
  async export(input: IntelligenceReportInput) {
    const report = await this.get(input)
    const lines: string[] = [
      [
        "metric",
        "basis",
        "unit",
        "value",
        "label",
        "series",
        "from",
        "to",
        "timezone",
        "previous",
        "changePercent",
        "contactId",
        "conversationId",
        "findingCode",
        "findingTitle",
      ]
        .map(csvCell)
        .join(","),
    ]
    for (const card of report.cards) {
      const values = card.rows.length
        ? card.rows
        : [{ label: "", value: card.value, series: null }]
      for (const row of values) {
        lines.push(
          [
            card.id,
            card.basis,
            card.unit,
            row.value === null ? "" : String(row.value),
            row.label,
            row.series ?? "",
            report.from.toISOString(),
            report.to.toISOString(),
            report.timezone,
            String(card.previous ?? ""),
            card.changePercent ?? "",
            row.contactId ?? "",
            row.conversationId ?? "",
            row.findingCode ?? "",
            row.findingTitle ?? "",
          ]
            .map(csvCell)
            .join(","),
        )
      }
    }
    return {
      filename: "conversation-intelligence.csv",
      contentType: "text/csv;charset=utf-8",
      content: lines.join("\r\n"),
    }
  },
}
const CSV_FORMULA = /^[\s]*[=+@\-\t\r]/u
export function csvCell(value: string | number) {
  if (typeof value === "number") {
    return `"${value}"`
  }
  const safe = CSV_FORMULA.test(value) ? `'${value}` : value
  return `"${safe.replaceAll('"', '""')}"`
}
