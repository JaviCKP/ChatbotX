"use client"
import {
  DateRangePresetFilter,
  resolvePresetOption,
} from "@chatbotx.io/analytics-nextjs/components/date-range-preset-filter"
import { formatDuration } from "@chatbotx.io/analytics-nextjs/utils/format-duration"
import BarChart from "@chatbotx.io/ui/components/charts/bar-chart"
import { ChartCardProvider } from "@chatbotx.io/ui/components/charts/chart-card-context"
import { DonutChart } from "@chatbotx.io/ui/components/charts/donut-chart"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Card as CardContainer } from "@chatbotx.io/ui/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@chatbotx.io/ui/components/ui/tabs"
import { useQuery } from "@tanstack/react-query"
import { eachDayOfInterval } from "date-fns"
import {
  ArrowDown,
  ArrowUp,
  Download,
  Ellipsis,
  EyeOff,
  Maximize,
  RotateCcw,
} from "lucide-react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useFormatter, useLocale, useTranslations } from "next-intl"
import { createLoader, useQueryStates } from "nuqs"
import { useEffect, useState } from "react"
import { z } from "zod"
import { downloadTextFile } from "@/features/conversions/lib/download-file"
import { formatChangePercent } from "@/features/post-analytics/lib/analytics-format"
import { toDayKey } from "@/features/post-analytics/lib/day-range"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import { intelligenceErrorKey } from "../lib/error-key"
import {
  reportParsers,
  reportTabs,
  reportWindow,
} from "../lib/report-search-params"
import {
  outcomeColors,
  RankedIssues,
  ReportTrend,
  sentimentColors,
} from "./report-charts"
import { metricValue, reportLabel, reportLabels } from "./report-labels"

type Card = Awaited<
  ReturnType<typeof client.conversationIntelligenceAPI.getReports>
>["cards"][number]
const loadReportFilters = createLoader(reportParsers)

const preferenceSchema = z.object({
  hidden: z.array(z.string()).max(26),
  order: z.array(z.string()).max(26),
})

export function IntelligenceReports({
  workspaceId,
  userId,
  timezone,
}: {
  workspaceId: string
  userId: string
  timezone: string
}) {
  const t = useTranslations("conversationIntelligence")
  const actions = useTranslations("actions")
  const format = useFormatter()
  const [, setFilters] = useQueryStates(reportParsers, {
    history: "push",
    shallow: true,
    scroll: false,
  })
  // Back can restore the previous URL before Next observes an optimistic update.
  // Read the selected tab and the report input from the same committed URL.
  const { from, to, tab, channels, inboxIds } = loadReportFilters(
    useSearchParams(),
  )
  const period = reportWindow(from, to, timezone)
  const { today, range, valid } = period
  const days = valid
    ? eachDayOfInterval({ start: range.from, end: range.to }).map(toDayKey)
    : []
  const [preferences, setPreferences] = useState<
    z.infer<typeof preferenceSchema>
  >({ hidden: [], order: [] })
  const [expandedId, setExpanded] = useState<string | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const storageKey = `ci-reports:${workspaceId}:${userId}`
  useEffect(() => {
    try {
      const stored = preferenceSchema.safeParse(
        JSON.parse(localStorage.getItem(storageKey) ?? "null"),
      )
      setPreferences(stored.success ? stored.data : { hidden: [], order: [] })
    } catch {
      /* Unavailable storage leaves defaults usable. */
    }
  }, [storageKey])
  const savePreferences = (next: z.infer<typeof preferenceSchema>) => {
    setPreferences(next)
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
    } catch {
      /* The current view remains usable. */
    }
  }
  const input = {
    workspaceId,
    from: period.from,
    to: period.to,
    channels,
    inboxIds,
  }
  const query = useQuery(
    orpc.conversationIntelligenceAPI.getReports.queryOptions({
      input,
      enabled: valid,
      retry: false,
    }),
  )
  const data = valid && !query.isError ? query.data : undefined
  const labels = reportLabels(t)
  const tabs = {
    outcomes: t("outcome"),
    issues: t("issues"),
    commitments: t("commitments"),
    business: t("businessInsights"),
  }
  const all = data?.cards ?? []
  const byId = new Map(all.map((card) => [card.id, card]))
  const ordered = [...new Set([...preferences.order, ...byId.keys()])].filter(
    (id) => byId.has(id),
  )
  const cards = ordered.flatMap((id) => {
    const card = byId.get(id)
    return card?.tab === tab && !preferences.hidden.includes(id) ? [card] : []
  })
  const expanded = cards.find((card) => card.id === expandedId)
  const move = (index: number, direction: number) => {
    const source = cards[index]
    const target = cards[index + direction]
    if (!(source && target)) {
      return
    }
    const order = [...ordered]
    order[ordered.indexOf(target.id)] = source.id
    order[ordered.indexOf(source.id)] = target.id
    savePreferences({ ...preferences, order })
  }
  const exportCsv = async () => {
    setExporting(true)
    setExportError(null)
    try {
      const file = await client.conversationIntelligenceAPI.exportReports(input)
      downloadTextFile({
        fileName: file.filename,
        mimeType: file.contentType,
        content: `\uFEFF${file.content}`,
      })
    } catch (error) {
      const key = intelligenceErrorKey(error)
      setExportError(t(key === "error" ? "exportFailed" : key))
    } finally {
      setExporting(false)
    }
  }
  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="font-semibold text-base">{t("title")}</h1>
          <p className="text-muted-foreground text-xs">
            {timezone}
            {data &&
              ` · ${format.dateTime(data.updatedAt, { dateStyle: "short", timeStyle: "short", timeZone: timezone })}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DateRangePresetFilter
            defaultPreset={resolvePresetOption(range, undefined, today)}
            initialFrom={range.from.getTime()}
            initialTo={range.to.getTime()}
            key={`${from}-${to}`}
            onChange={(next) =>
              setFilters({ from: toDayKey(next.from), to: toDayKey(next.to) })
            }
            onRefresh={() => {
              if (valid) {
                query.refetch()
              }
            }}
            today={today}
          />
          <Button
            aria-label={t("exportCsv")}
            disabled={!data || exporting}
            onClick={exportCsv}
            size="sm"
            title={t("allCards")}
            variant="outline"
          >
            <Download />
            {t("exportCsv")}
            <span className="hidden sm:inline"> · {t("allCards")}</span>
          </Button>
          <Button
            aria-label={t("resetView")}
            onClick={() => savePreferences({ hidden: [], order: [] })}
            size="icon"
            title={t("resetView")}
            variant="ghost"
          >
            <RotateCcw />
          </Button>
        </div>
      </div>
      {exportError && (
        <p className="text-destructive text-sm" role="alert">
          {exportError}
        </p>
      )}
      <Tabs
        onValueChange={(value) => {
          const next = reportTabs.find((key) => key === value)
          if (next) {
            setExpanded(null)
            setFilters({ tab: next })
          }
        }}
        value={tab}
      >
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <TabsList
            activateOnFocus
            aria-label={t("title")}
            className="w-full max-w-full px-3 sm:w-fit [&>div]:grid [&>div]:grid-cols-2 [&>div]:gap-x-3 [&>div]:gap-y-0 sm:[&>div]:flex sm:[&>div]:gap-5"
          >
            {reportTabs.map((key) => (
              <TabsTrigger
                className="whitespace-normal py-2 sm:whitespace-nowrap"
                key={key}
                value={key}
              >
                {tabs[key]}
              </TabsTrigger>
            ))}
          </TabsList>
          {!!preferences.hidden.length && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button size="sm" variant="outline" />}
              >
                {t("show")} ({preferences.hidden.length})
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                {preferences.hidden.map((id) => (
                  <DropdownMenuItem
                    key={id}
                    onClick={() =>
                      savePreferences({
                        ...preferences,
                        hidden: preferences.hidden.filter(
                          (item) => item !== id,
                        ),
                      })
                    }
                  >
                    {labels[id]}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        <TabsContent className="min-w-0" value={tab}>
          {!valid && (
            <div role="alert">
              {t("invalidRange")}{" "}
              <Button
                onClick={() => setFilters({ from: null, to: null })}
                variant="link"
              >
                {t("resetView")}
              </Button>
            </div>
          )}
          {valid && query.isError && (
            <div role="alert">
              {t(intelligenceErrorKey(query.error))}{" "}
              <Button onClick={() => query.refetch()} variant="link">
                {t("reload")}
              </Button>
            </div>
          )}
          {valid && query.isPending && <Skeleton className="h-40" />}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {cards.map((card, index) => {
              const large =
                card.rows.length > 0 ||
                card.basis === "series" ||
                card.basis === "breakdown" ||
                card.id === "B4"
              const tileClass = large
                ? "min-w-0 gap-3 py-4 lg:col-span-2"
                : "min-w-0 gap-3 py-4"
              return (
                <CardContainer
                  className={
                    card.id === "B4"
                      ? "col-span-full min-w-0 gap-3 py-4"
                      : tileClass
                  }
                  key={card.id}
                >
                  <div className="flex items-start justify-between gap-1 px-4">
                    <h2 className="font-medium text-sm">{labels[card.id]}</h2>
                    <div className="flex shrink-0">
                      <Button
                        aria-label={t("fullscreen")}
                        className="size-7"
                        onClick={() => setExpanded(card.id)}
                        size="icon"
                        variant="ghost"
                      >
                        <Maximize />
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button
                              aria-label={actions("more")}
                              className="size-7"
                              size="icon"
                              variant="ghost"
                            />
                          }
                        >
                          <Ellipsis />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            disabled={index === 0}
                            onClick={() => move(index, -1)}
                          >
                            <ArrowUp />
                            {t("moveUp")}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={index === cards.length - 1}
                            onClick={() => move(index, 1)}
                          >
                            <ArrowDown />
                            {t("moveDown")}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() =>
                              savePreferences({
                                order: ordered,
                                hidden: [...preferences.hidden, card.id],
                              })
                            }
                          >
                            <EyeOff />
                            {t("hide")}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                  <ReportCard
                    card={card}
                    days={days}
                    workspaceId={workspaceId}
                  />
                </CardContainer>
              )
            })}
          </div>
        </TabsContent>
      </Tabs>
      <Dialog
        onOpenChange={(open) => {
          if (!open) {
            setExpanded(null)
          }
        }}
        open={!!expanded}
      >
        {expanded && (
          <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-5xl">
            <DialogHeader>
              <DialogTitle>{labels[expanded.id]}</DialogTitle>
            </DialogHeader>
            <ReportCard
              card={expanded}
              days={days}
              expanded
              workspaceId={workspaceId}
            />
          </DialogContent>
        )}
      </Dialog>
    </div>
  )
}

function ReportCard({
  card,
  days,
  workspaceId,
  expanded = false,
}: {
  card: Card
  days: string[]
  workspaceId: string
  expanded?: boolean
}) {
  const t = useTranslations("conversationIntelligence")
  const locale = useLocale()
  const format = useFormatter()
  const compared = useTranslations("posts.analytics.kpi")
  const fields = useTranslations("fields")
  const display = (value: number | null) =>
    card.unit === "hours" && value !== null && value > 0
      ? formatDuration(value * 3600, locale)
      : metricValue(
          value,
          card.unit,
          (n) => format.number(n, { maximumFractionDigits: 2 }),
          t("hours"),
        )
  const current = card.basis === "current"
  const findings = card.id === "B4"
  const [sort, setSort] = useState<{
    column: "contactId" | "findingTitle" | "label" | "series"
    ascending: boolean
  } | null>(null)
  const ordered = findings && sort ? [...card.rows] : card.rows
  if (findings && sort) {
    const collator = new Intl.Collator(locale, { numeric: true })
    ordered.sort(
      (a, b) =>
        collator.compare(a[sort.column] ?? "", b[sort.column] ?? "") *
        (sort.ascending ? 1 : -1),
    )
  }
  const [visible, setVisible] = useState(25)
  const keys = new Map<string, number>()
  const rows = (findings ? ordered.slice(0, visible) : ordered).map((row) => {
    const key = JSON.stringify([row.label, row.series])
    const occurrence = (keys.get(key) ?? 0) + 1
    keys.set(key, occurrence)
    return {
      key: `${key}-${occurrence}`,
      ...row,
      category: row.label,
      label: reportLabel(t, card.id, row.label),
      series: row.series ? reportLabel(t, card.id, row.series) : null,
    }
  })
  const series = card.basis === "series"
  if (series) {
    rows.sort((a, b) => a.label.localeCompare(b.label))
  }
  const chart = rows.length > 0 && !findings
  const groups = Map.groupBy(rows, (row) => row.label)
  const change = card.changePercent
  const direction = sort?.ascending ? "ascending" : "descending"
  const comparison =
    change == null ? (
      <>
        {t("period")} · {t("previous")} {display(card.previous)}
      </>
    ) : (
      <span title={`${t("previous")} ${display(card.previous)}`}>
        <strong className="text-foreground">
          {formatChangePercent(change, locale)}
        </strong>{" "}
        {compared("vsPrevious")}
      </span>
    )
  function renderChart() {
    if (card.id === "O5" || card.id === "B2") {
      return (
        <ReportTrend
          days={days}
          rows={card.rows}
          sentimentTrend={card.id === "B2"}
        />
      )
    }
    if (card.id === "B1" || card.id === "O6") {
      return (
        <DonutChart
          compact
          data={rows.map((row) => ({
            name: row.label,
            value: row.value ?? 0,
            color: (card.id === "B1" ? sentimentColors : outcomeColors).get(
              row.category,
            ),
          }))}
          valueLabel={reportLabels(t)[card.id] ?? t("outcome")}
        />
      )
    }
    if (card.id === "B3") {
      return <RankedIssues expanded={expanded} rows={rows} />
    }
    return (
      <BarChart
        categoricalColors={series}
        colorKeys={
          series
            ? [t("newItems"), t(card.id === "I7" ? "resolved" : "verified")]
            : undefined
        }
        data={(series ? days : [...groups.keys()]).map((name) => ({
          name: series
            ? format.dateTime(new Date(name), {
                day: "numeric",
                month: "short",
                timeZone: "UTC",
              })
            : name,
          value: (groups.get(name) ?? []).flatMap((row) =>
            row.value === null
              ? []
              : [
                  {
                    label: row.series ?? t("period"),
                    value: row.value,
                  },
                ],
          ),
        }))}
        locale={locale}
      />
    )
  }
  const columns = {
    contactId: fields("contact.label"),
    findingTitle: t("finding"),
    label: t("reason"),
    series: t("nextAction"),
  } as const
  return (
    <>
      <div className="space-y-1 px-4">
        <p className="font-semibold text-2xl tabular-nums">
          {display(card.value)}
        </p>
        <p
          className="text-muted-foreground text-xs"
          title={t(current ? "currentHint" : "periodHint")}
        >
          {current ? t("current") : comparison}
        </p>
      </div>
      {chart && (
        <div
          className={
            expanded
              ? "[&_[data-slot=chart]]:aspect-auto [&_[data-slot=chart]]:h-[50dvh] [&_[data-slot=chart]]:w-full"
              : "[&_[data-slot=chart]]:aspect-auto [&_[data-slot=chart]]:h-56 [&_[data-slot=chart]]:w-full"
          }
        >
          <ChartCardProvider>{renderChart()}</ChartCardProvider>
        </div>
      )}
      {!!rows.length && (findings || expanded) && (
        <div className="px-4">
          <Table>
            <TableHeader>
              <TableRow>
                {findings ? (
                  (
                    ["contactId", "findingTitle", "label", "series"] as const
                  ).map((column) => (
                    <TableHead
                      aria-sort={sort?.column === column ? direction : "none"}
                      key={column}
                    >
                      <Button
                        onClick={() =>
                          setSort({
                            column,
                            ascending:
                              sort?.column !== column || !sort.ascending,
                          })
                        }
                        size="sm"
                        variant="ghost"
                      >
                        {columns[column]}
                        {sort?.column === column && !sort.ascending ? (
                          <ArrowDown />
                        ) : (
                          <ArrowUp />
                        )}
                      </Button>
                    </TableHead>
                  ))
                ) : (
                  <>
                    <TableHead>{t("title")}</TableHead>
                    <TableHead>{t("outcome")}</TableHead>
                  </>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.slice(0, visible).map((row) => (
                <TableRow key={row.key}>
                  {findings && (
                    <>
                      <TableCell>
                        {row.conversationId && row.contactId ? (
                          <Link
                            className="text-primary hover:underline"
                            href={`/space/${workspaceId}/inbox?conversationId=${row.conversationId}`}
                          >
                            {row.contactId}
                          </Link>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell className="whitespace-normal [overflow-wrap:anywhere]">
                        {row.findingTitle ?? t("finding")}
                      </TableCell>
                    </>
                  )}
                  <TableCell className="whitespace-normal [overflow-wrap:anywhere]">
                    {row.label}
                    {!findings && row.series && ` · ${row.series}`}
                  </TableCell>
                  <TableCell className="whitespace-normal [overflow-wrap:anywhere]">
                    {findings ? (row.series ?? "—") : display(row.value)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {visible < card.rows.length && (
            <Button onClick={() => setVisible(visible + 25)} variant="outline">
              {t("loadMore")}
            </Button>
          )}
        </div>
      )}
    </>
  )
}
