"use client"
import { issueGroup } from "@chatbotx.io/database/partials"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { useFormatter, useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import { intelligenceErrorKey } from "../lib/error-key"
import {
  commandKeys,
  commitmentStates,
  outcomes,
  priorities,
} from "../lib/labels"
import { EvidenceLinks } from "./evidence-links"
import { IssueEditor } from "./issue-editor"

export function CustomerIssues({
  workspaceId,
  conversationId,
}: {
  workspaceId: string
  conversationId: string
}) {
  const t = useTranslations("conversationIntelligence")
  const capabilities = useQuery(
    orpc.conversationIntelligenceAPI.getCapabilities.queryOptions({
      input: { workspaceId },
    }),
  )
  const list = useInfiniteQuery({
    queryKey: orpc.conversationIntelligenceAPI.listIssues.key({
      input: {
        workspaceId,
        id: conversationId,
        section: "issues",
        sort: "priority",
      },
    }),
    enabled: capabilities.data?.issues === true,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      client.conversationIntelligenceAPI.listIssues({
        workspaceId,
        id: conversationId,
        section: "issues",
        sort: "priority",
        before: pageParam,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    staleTime: 0,
  })
  const [showAll, setShowAll] = useState(false)
  const { isFetching, isError, fetchNextPage } = list
  // A fast response may batch both fetching transitions into a single render.
  const nextCursor = list.data?.pages.at(-1)?.nextCursor
  // A database count alone can expose issues whose evidence is no longer readable.
  // Continue only while the user explicitly requests the full list for this chat.
  useEffect(() => {
    if (!showAll) {
      return
    }
    if (isError || !nextCursor || !capabilities.data?.issues) {
      setShowAll(false)
    } else if (!isFetching) {
      fetchNextPage({ cancelRefetch: false })
    }
  }, [
    showAll,
    capabilities.data?.issues,
    nextCursor,
    isFetching,
    isError,
    fetchNextPage,
  ])
  const actions = useTranslations("actions")
  const standalone = useInfiniteQuery({
    queryKey: orpc.conversationIntelligenceAPI.listIssues.key({
      input: { workspaceId, id: conversationId, section: "commitments" },
    }),
    enabled: capabilities.data?.issues === true,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      client.conversationIntelligenceAPI.listIssues({
        workspaceId,
        id: conversationId,
        section: "commitments",
        commitmentsBefore: pageParam,
      }),
    getNextPageParam: (page) => page.nextCommitmentsCursor ?? undefined,
    staleTime: 0,
  })
  const commitments = [
    ...new Map(
      standalone.data?.pages.flatMap((page) =>
        page.commitments.map((item) => [item.id, item] as const),
      ),
    ).values(),
  ]
  const [selected, setSelected] = useState<string | null>(null)
  if (capabilities.isPending) {
    return <Skeleton className="h-12" />
  }
  if (capabilities.isError) {
    return (
      <div role="alert">
        {t(intelligenceErrorKey(capabilities.error))}
        <Button onClick={() => capabilities.refetch()} variant="link">
          {t("reload")}
        </Button>
      </div>
    )
  }
  if (!capabilities.data?.issues) {
    return null
  }
  const items = list.isError
    ? []
    : [
        ...new Map(
          list.data?.pages.flatMap((page) =>
            page.items.map((item) => [item.id, item] as const),
          ),
        ).values(),
      ]
  const groups = Map.groupBy(items, issueGroup)
  const headings = {
    OPEN: t("openIssues"),
    RESOLVED: t("resolved"),
    CLOSED: t("closedIssues"),
  }
  const count = (value: number) =>
    list.hasNextPage ? `≥${value}` : String(value)
  return (
    <section className="min-w-0 space-y-2 border-t pt-3">
      <h3 className="font-semibold">
        {t("issues")} {list.isSuccess && `(${count(items.length)})`}
      </h3>
      {list.isPending && <Skeleton className="h-20" />}
      {list.isError && (
        <p role="alert">
          {t(intelligenceErrorKey(list.error))}{" "}
          <Button onClick={() => list.refetch()} variant="link">
            {t("reload")}
          </Button>
        </p>
      )}
      {!list.isError && list.data && !list.hasNextPage && !items.length && (
        <p className="text-muted-foreground">{t("noIssues")}</p>
      )}
      {!!items.length &&
        (["OPEN", "RESOLVED", "CLOSED"] as const).map((status) =>
          status === "CLOSED" && !groups.has(status) ? null : (
            <details key={status} open={status === "OPEN"}>
              <summary>
                {headings[status]} ({count(groups.get(status)?.length ?? 0)})
              </summary>
              {groups.get(status)?.map((issue) => (
                <Button
                  aria-expanded={selected === issue.id}
                  className="my-1 h-auto w-full min-w-0 flex-col items-start gap-1 whitespace-normal border-s-2 text-start aria-expanded:bg-muted data-[priority=HIGH]:border-s-destructive data-[priority=MEDIUM]:border-s-chart-3 data-[priority=URGENT]:border-s-destructive"
                  data-priority={issue.priority}
                  key={issue.id}
                  onClick={() =>
                    setSelected(selected === issue.id ? null : issue.id)
                  }
                  variant="ghost"
                >
                  <span className="wrap-anywhere line-clamp-2 w-full">
                    {issue.title} ({issue.occurrenceCount})
                  </span>
                  <span className="flex flex-wrap items-center gap-1 text-muted-foreground text-xs">
                    <Badge
                      variant={
                        issue.priority === "URGENT"
                          ? "destructive"
                          : "secondary"
                      }
                    >
                      {t(priorities[issue.priority])}
                    </Badge>
                    <Badge variant="outline">
                      {t(outcomes[issue.outcome])}
                    </Badge>
                  </span>
                </Button>
              ))}
            </details>
          ),
        )}
      {list.hasNextPage && (
        <div className="flex flex-wrap gap-1">
          <Button
            disabled={list.isFetchingNextPage}
            onClick={() => list.fetchNextPage()}
            variant="outline"
          >
            {t("loadMore")}
          </Button>
          <Button onClick={() => setShowAll(!showAll)} variant="link">
            {showAll ? actions("cancel") : t("allIssues")}
          </Button>
        </div>
      )}
      {selected && (
        <IssueDetail
          capabilities={capabilities.data}
          conversationId={conversationId}
          issueId={selected}
          key={selected}
          onSelect={setSelected}
          options={items}
          workspaceId={workspaceId}
        />
      )}
      {standalone.isPending && <Skeleton className="h-12" />}
      {!!commitments.length && (
        <h3 className="font-medium">
          {t("standaloneCommitments")} ({standalone.hasNextPage && "≥"}
          {commitments.length})
        </h3>
      )}
      {standalone.isError && (
        <p role="alert">
          {t(intelligenceErrorKey(standalone.error))}{" "}
          <Button onClick={() => standalone.refetch()} variant="link">
            {t("reload")}
          </Button>
        </p>
      )}
      {!standalone.isError &&
        commitments.map((commitment) => (
          <div className="border-s-2 ps-2" key={commitment.id}>
            <Badge variant="secondary">
              {t(commitmentStates[commitment.state])}
            </Badge>
            <p>{commitment.description}</p>
            <p>{commitment.responsibleParty}</p>
            {commitment.analysisId && (
              <EvidenceLinks
                analysisId={commitment.analysisId}
                conversationId={commitment.conversationId}
                refs={commitment.refs}
                workspaceId={workspaceId}
              />
            )}
            {capabilities.data.canVerify && commitment.state === "PENDING" && (
              <IssueEditor
                commitment={commitment}
                conversationId={conversationId}
                onDone={() => setSelected(null)}
                options={items}
                workspaceId={workspaceId}
              />
            )}
          </div>
        ))}
      {standalone.hasNextPage && (
        <Button
          disabled={standalone.isFetchingNextPage}
          onClick={() => standalone.fetchNextPage()}
          variant="outline"
        >
          {t("loadMore")} · {t("commitments")}
        </Button>
      )}
    </section>
  )
}

type IssueOptions = Awaited<
  ReturnType<typeof client.conversationIntelligenceAPI.listIssues>
>["items"]
function IssueDetail({
  workspaceId,
  conversationId,
  issueId,
  options,
  capabilities,
  onSelect,
}: {
  workspaceId: string
  conversationId: string
  issueId: string
  options: IssueOptions
  capabilities: { canEdit: boolean; canVerify: boolean }
  onSelect: (id: string) => void
}) {
  const t = useTranslations("conversationIntelligence")
  const format = useFormatter()
  const detail = useQuery(
    orpc.conversationIntelligenceAPI.getIssue.queryOptions({
      input: { workspaceId, id: conversationId, issueId },
      staleTime: 0,
    }),
  )
  const [auditOpen, setAuditOpen] = useState(false)
  const events = useInfiniteQuery({
    enabled: auditOpen,
    staleTime: 0,
    queryKey: orpc.conversationIntelligenceAPI.listIssueEvents.key({
      input: { workspaceId, id: conversationId, issueId },
    }),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      client.conversationIntelligenceAPI.listIssueEvents({
        workspaceId,
        id: conversationId,
        issueId,
        before: pageParam,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  })
  if (
    detail.isError &&
    (!detail.data || intelligenceErrorKey(detail.error) !== "error")
  ) {
    return (
      <p role="alert">
        {t(intelligenceErrorKey(detail.error))}{" "}
        <Button onClick={() => detail.refetch()} variant="link">
          {t("reload")}
        </Button>
      </p>
    )
  }
  if (!detail.data) {
    return <Skeleton className="h-28" />
  }
  const data = detail.data
  return (
    <div className="min-w-0 space-y-3 border-s-2 ps-3">
      {detail.isError && <p role="alert">{t("error")}</p>}
      <h4 className="font-medium">{data.issue.title}</h4>
      {capabilities.canEdit && (
        <IssueEditor
          conversationId={conversationId}
          detail={data}
          onDone={(id) => {
            if (id) {
              onSelect(id)
            }
          }}
          options={options}
          workspaceId={workspaceId}
        />
      )}
      {data.occurrences.map((occurrence) => (
        <div className="border-s-2 ps-2" key={occurrence.id}>
          <EvidenceLinks
            analysisId={occurrence.analysisId}
            conversationId={occurrence.conversationId}
            refs={occurrence.refs}
            workspaceId={workspaceId}
          />
          {occurrence.proposedIssueId && <p>{t("reviewMatch")}</p>}
        </div>
      ))}
      {data.commitments.map((commitment) => (
        <div className="border-t pt-2" key={commitment.id}>
          <p>{commitment.description}</p>
          <p>{commitment.responsibleParty}</p>
          {commitment.dueAt && (
            <p>
              {format.dateTime(commitment.dueAt, {
                dateStyle: "short",
                timeStyle: "short",
              })}
            </p>
          )}
          <p>{t(commitmentStates[commitment.state])}</p>
          {commitment.analysisId && (
            <EvidenceLinks
              analysisId={commitment.analysisId}
              conversationId={commitment.conversationId}
              refs={commitment.refs}
              workspaceId={workspaceId}
            />
          )}
          {capabilities.canVerify && commitment.state === "PENDING" && (
            <IssueEditor
              commitment={commitment}
              conversationId={conversationId}
              onDone={() => onSelect(issueId)}
              options={options}
              workspaceId={workspaceId}
            />
          )}
        </div>
      ))}
      <details onToggle={(event) => setAuditOpen(event.currentTarget.open)}>
        <summary>{t("issueHistory")}</summary>
        {events.isLoading && <Skeleton className="h-10" />}
        {events.isError && (
          <p role="alert">
            {t(intelligenceErrorKey(events.error))}{" "}
            <Button onClick={() => events.refetch()} variant="link">
              {t("reload")}
            </Button>
          </p>
        )}
        {!events.isError &&
          events.data?.pages
            .flatMap((page) => page.items)
            .map((event) => (
              <p className="border-b py-1" key={event.id}>
                {format.dateTime(event.createdAt, {
                  dateStyle: "short",
                  timeStyle: "short",
                })}{" "}
                ·{" "}
                {event.type === "DETECTED"
                  ? t("insights")
                  : `${t(commandKeys[event.type])} · ${event.reason}`}
              </p>
            ))}
        {events.hasNextPage && (
          <Button onClick={() => events.fetchNextPage()} variant="outline">
            {t("loadMore")}
          </Button>
        )}
      </details>
    </div>
  )
}
