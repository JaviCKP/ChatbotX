import { intelligenceOutcome, issueGroup } from "@chatbotx.io/database/partials"
import type { intelligenceReportRepository } from "@chatbotx.io/database/repositories"
import { formatInTimeZone } from "date-fns-tz"
import {
  type IntelligenceReportCard,
  type IntelligenceReportId,
  intelligenceReportCatalog,
} from "./report-catalog"

type Data = NonNullable<
  Awaited<ReturnType<typeof intelligenceReportRepository.load>>
>
/** The issue's outcome after the event, whether or not the event changed it. */
function outcomeOf(event: Data["events"][number]) {
  if (event.type === "VERIFY") {
    return null
  }
  const raw = event.payload.request
  const request = raw && typeof raw === "object" ? raw : null
  if (
    event.type === "REVIEW" &&
    !(request && "acceptMatch" in request && request.acceptMatch === true)
  ) {
    return null
  }
  const recorded = intelligenceOutcome.safeParse(event.payload.outcome)
  if (recorded.success) {
    return recorded.data
  }
  const legacy = intelligenceOutcome.safeParse(
    request && "outcome" in request ? request.outcome : null,
  )
  if (event.type === "REOPEN") {
    return legacy.success && legacy.data !== "RESOLVED"
      ? legacy.data
      : "WAITING_BUSINESS"
  }
  return event.type === "CORRECT" && legacy.success ? legacy.data : null
}

function compareIds(a: string, b: string) {
  if (a === b) {
    return 0
  }
  return BigInt(a) < BigInt(b) ? -1 : 1
}
const inPeriod = (date: Date | null, from: Date, to: Date) =>
  !!date && date >= from && date < to
const count = <T>(items: T[], key: (item: T) => string) => {
  const values = new Map<string, number>()
  for (const item of items) {
    const label = key(item)
    values.set(label, (values.get(label) ?? 0) + 1)
  }
  return [...values]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, value]) => ({ label, value, series: null as string | null }))
}

/** Pure deterministic calculation over source-validated, permission-filtered rows. */
export function calculateIntelligenceReports(
  data: Data,
  from: Date,
  to: Date,
  timezone: string,
  now: Date,
) {
  const cards = new Map<IntelligenceReportId, IntelligenceReportCard>(
    intelligenceReportCatalog.map(([id, tab, unit, basis]) => [
      id,
      { id, tab, unit, basis, value: 0, previous: null, rows: [] },
    ]),
  )
  const set = (
    id: IntelligenceReportId,
    value: number | null,
    rows: IntelligenceReportCard["rows"] = [],
  ) => {
    const card = cards.get(id)
    if (card) {
      card.value = value
      card.rows = rows
    }
  }
  const latest = new Map<string, Data["analyses"][number]>()
  for (const analysis of data.analyses) {
    if (
      inPeriod(analysis.analyzedAt, from, to) &&
      (!latest.has(analysis.episodeId) ||
        (latest.get(analysis.episodeId)?.versionNo ?? 0) < analysis.versionNo)
    ) {
      latest.set(analysis.episodeId, analysis)
    }
  }
  const analyses = [...latest.values()]
  const currentIssues = data.issues.filter((issue) => !issue.canonicalId)
  // redirectAliases flattens the live chain. Use the original edges for historical periods.
  const redirects = new Map<string, string | null>()
  for (const event of data.events) {
    const sourceId = event.payload.sourceId
    if (
      (event.type === "MERGE" || event.payload.redirected === true) &&
      typeof sourceId === "string" &&
      event.issueId
    ) {
      redirects.set(sourceId, event.createdAt < to ? event.issueId : null)
    }
  }
  const byId = new Map(
    data.issues.map((issue) => [
      issue.id,
      redirects.has(issue.id) ? redirects.get(issue.id) : issue.canonicalId,
    ]),
  )
  const issues = data.issues.filter((issue) => !byId.get(issue.id))
  const canonicalIds = new Map<string, string>()
  const canonical = (sourceId: string) => {
    let id = sourceId
    const visited = new Set<string>()
    while (byId.get(id) && !visited.has(id)) {
      const known = canonicalIds.get(id)
      if (known) {
        id = known
        break
      }
      visited.add(id)
      id = byId.get(id) ?? id
    }
    for (const alias of visited) {
      canonicalIds.set(alias, id)
    }
    return id
  }
  const day = (date: Date) => formatInTimeZone(date, timezone, "yyyy-MM-dd")
  const dailyOutcomes = new Map<string, { outcome: string; at: Date }>()
  const dailyResolved = new Map<string, Date>()
  const issueOutcomes = new Map<string, { outcome: string; at: Date }>()
  const resolved = new Map<string, Date>()
  for (const event of [...data.events].sort(
    (a, b) =>
      a.createdAt.getTime() - b.createdAt.getTime() || compareIds(a.id, b.id),
  )) {
    if (!(event.issueId && inPeriod(event.createdAt, from, to))) {
      continue
    }
    const outcome = outcomeOf(event)
    if (typeof outcome !== "string") {
      continue
    }
    const id = canonical(event.issueId)
    if (!byId.has(id) || byId.get(id)) {
      continue
    }
    // O2/O5 measure state, so every event counts. O3/I6/I7 count only a
    // transition into RESOLVED; events written before the flag existed count.
    issueOutcomes.set(id, { outcome, at: event.createdAt })
    dailyOutcomes.set(`${id}:${day(event.createdAt)}`, {
      outcome,
      at: event.createdAt,
    })
    if (outcome === "RESOLVED" && event.payload.outcomeChanged !== false) {
      resolved.set(id, event.createdAt)
      dailyResolved.set(`${id}:${day(event.createdAt)}`, event.createdAt)
    }
  }
  const known = [...issueOutcomes.values()].filter(
    (item) => item.outcome !== "UNKNOWN",
  )
  const firstResolved = issues.filter((issue) =>
    inPeriod(issue.firstResolvedAt, from, to),
  )
  set("O1", analyses.length)
  set(
    "O2",
    known.length
      ? (100 * known.filter((item) => item.outcome === "RESOLVED").length) /
          known.length
      : null,
  )
  set("O3", resolved.size)
  set(
    "O4",
    firstResolved.length
      ? firstResolved.reduce(
          (total, issue) =>
            total +
            ((issue.firstResolvedAt?.getTime() ?? 0) -
              issue.firstReportedAt.getTime()) /
              3_600_000,
          0,
        ) / firstResolved.length
      : null,
  )
  set(
    "O6",
    analyses.length,
    count(analyses, (analysis) => analysis.output.outcome),
  )
  const episodes = data.episodes.filter((episode) =>
    inPeriod(episode.startedAt, from, to),
  )
  // For a closed period we only have immutable analysis timestamps, not a history of job transitions.
  const coverage = (episode: Data["episodes"][number]) => {
    if (to > now) {
      return episode.jobState
    }
    return latest.has(episode.id) ? "completed" : "UNKNOWN"
  }
  set("O7", episodes.length, count(episodes, coverage))
  const open = currentIssues.filter((issue) => issueGroup(issue) === "OPEN")
  const newIssues = issues.filter((issue) =>
    inPeriod(issue.firstReportedAt, from, to),
  )
  set("I1", open.length)
  set("I2", open.filter((issue) => issue.priority === "URGENT").length)
  set("I3", open.filter((issue) => issue.priority === "HIGH").length)
  set("I4", new Set(open.map((issue) => issue.contactId)).size)
  set("I5", newIssues.length)
  set("I6", resolved.size)
  set(
    "I8",
    open.length,
    count(open, (issue) => issue.priority),
  )
  set(
    "I9",
    open.length,
    count(open, (issue) => {
      const days =
        (now.getTime() - issue.firstReportedAt.getTime()) / 86_400_000
      if (days < 1) {
        return "<1d"
      }
      if (days < 3) {
        return "1–<3d"
      }
      if (days < 7) {
        return "3–<7d"
      }
      return "7d+"
    }),
  )
  const newCommitments = data.commitments.filter((item) =>
    inPeriod(item.createdAt, from, to),
  )
  const verified = data.commitments.filter(
    (item) => item.state === "VERIFIED" && inPeriod(item.verifiedAt, from, to),
  )
  const pending = data.commitments.filter((item) => item.state === "PENDING")
  set("C1", newCommitments.length)
  set("C2", verified.length)
  set("C3", pending.length)
  set("C4", pending.filter((item) => item.dueAt && item.dueAt < now).length)
  set(
    "C6",
    pending.length,
    count(pending, (item) => item.responsibleParty ?? "UNKNOWN"),
  )
  set(
    "B1",
    analyses.length,
    count(analyses, (analysis) => analysis.details?.sentiment ?? "UNKNOWN"),
  )
  set(
    "B3",
    newIssues.length,
    count(newIssues, (issue) => issue.intent).sort((a, b) => b.value - a.value),
  )
  type Finding = NonNullable<
    Data["analyses"][number]["details"]
  >["findings"][number]
  // Per conversation, only the newest analysis's findings are current. A code
  // dates from the first version of the unbroken run of versions citing it.
  const findingRuns = new Map<
    string,
    { contactId: string; codes: Map<string, { at: Date; finding: Finding }> }
  >()
  const episodesById = new Map(data.episodes.map((row) => [row.id, row]))
  for (const analysis of data.analyses
    .filter((row) => row.analyzedAt < to)
    .sort(
      (a, b) =>
        a.analyzedAt.getTime() - b.analyzedAt.getTime() ||
        compareIds(a.id, b.id),
    )) {
    const episode = episodesById.get(analysis.episodeId)
    if (!episode?.conversationId) {
      continue
    }
    const previous = findingRuns.get(episode.conversationId)?.codes
    const codes = new Map<string, { at: Date; finding: Finding }>()
    for (const finding of analysis.details?.findings ?? []) {
      codes.set(finding.code, {
        at: previous?.get(finding.code)?.at ?? analysis.analyzedAt,
        finding,
      })
    }
    findingRuns.set(episode.conversationId, {
      contactId: episode.contactId,
      codes,
    })
  }
  const findings = [...findingRuns].flatMap(([conversationId, run]) =>
    [...run.codes.values()].map((item) => ({
      ...item,
      conversationId,
      contactId: run.contactId,
    })),
  )
  const activeFindings = findings.filter(
    (item) => inPeriod(item.at, from, to) && item.finding.status !== "CLOSED",
  )
  set(
    "B4",
    activeFindings.length,
    activeFindings.map(({ finding, conversationId, contactId }) => ({
      conversationId,
      contactId,
      findingTitle: finding.title,
      findingCode: finding.code,
      label: finding.reason,
      value: 1,
      series: finding.suggestedAction,
    })),
  )
  const series = (items: Date[], name: string) =>
    count(items, day).map((row) => ({ ...row, series: name }))
  set("I7", newIssues.length + dailyResolved.size, [
    ...series(
      newIssues.map((issue) => issue.firstReportedAt),
      "new",
    ),
    ...series([...dailyResolved.values()], "resolved"),
  ])
  set("C5", newCommitments.length + verified.length, [
    ...series(
      newCommitments.map((item) => item.createdAt),
      "new",
    ),
    ...series(
      verified.flatMap((item) => (item.verifiedAt ? [item.verifiedAt] : [])),
      "verified",
    ),
  ])
  const sentiments = count(
    analyses,
    (analysis) =>
      `${day(analysis.analyzedAt)}|${analysis.details?.sentiment ?? "UNKNOWN"}`,
  )
  set(
    "B2",
    analyses.length,
    sentiments.map((row) => ({
      ...row,
      label: row.label.split("|")[0] ?? "",
      series: row.label.split("|")[1] ?? "UNKNOWN",
    })),
  )
  const days = new Map<string, { resolved: number; total: number }>()
  for (const item of dailyOutcomes.values()) {
    if (item.outcome === "UNKNOWN") {
      continue
    }
    const label = day(item.at)
    const totals = days.get(label) ?? { resolved: 0, total: 0 }
    totals.total++
    totals.resolved += Number(item.outcome === "RESOLVED")
    days.set(label, totals)
  }
  set(
    "O5",
    cards.get("O2")?.value ?? null,
    [...days].map(([label, value]) => ({
      label,
      value: value.total ? (value.resolved / value.total) * 100 : null,
      series: null,
    })),
  )
  return [...cards.values()]
}
