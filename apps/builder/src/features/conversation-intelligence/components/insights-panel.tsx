"use client"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@chatbotx.io/ui/components/ui/accordion"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import { useContext, useEffect, useRef, useState } from "react"
import { ChatStoreContext } from "@/features/chat/store/chat-store-provider"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateIntelligence } from "../hooks/use-intelligence"
import { intelligenceErrorKey } from "../lib/error-key"
import { outcomes, priorities, stateKeys } from "../lib/labels"
import type { IntelligenceResource } from "../schema/resource"
import { AnalysisDetails } from "./analysis-details"
import { CustomerIssues } from "./customer-issues"
import { EvidenceLinks } from "./evidence-links"
import { HistorySelector } from "./history-selector"
export function InsightsPanel({
  workspaceId,
  conversationId,
}: {
  workspaceId: string
  conversationId: string
}) {
  const t = useTranslations("conversationIntelligence")
  const format = useFormatter()
  const query = useQuery(
    orpc.conversationIntelligenceAPI.get.queryOptions({
      input: { workspaceId, id: conversationId },
      refetchInterval: (query) => {
        const data = query.state.data
        const episode = data?.episode
        if (!episode) {
          return false
        }
        if (episode.jobState === "running") {
          return 5000
        }
        if (
          episode.jobState === "pending" ||
          (episode.jobState === "failed" && !data?.preview.blockedReason)
        ) {
          return Math.max(
            5000,
            Math.min(60_000, new Date(episode.dueAt).getTime() - Date.now()),
          )
        }
        return false
      },
      refetchOnWindowFocus: "always",
    }),
  )
  const store = useContext(ChatStoreContext)
  const cache = useQueryClient()
  const latest = query.data ? (query.data.analysis?.id ?? null) : undefined
  const previous = useRef<string | null | undefined>(latest)
  useEffect(() => {
    if (!store) {
      return
    }
    const input = { workspaceId, id: conversationId }
    let timer: ReturnType<typeof setTimeout>
    const unsubscribe = store.subscribe((state, before) => {
      if (
        state.messagesConversationId !== conversationId ||
        before.messagesConversationId !== conversationId ||
        state.messages.at(-1)?.id === before.messages.at(-1)?.id
      ) {
        return
      }
      clearTimeout(timer)
      timer = setTimeout(() => {
        cache.invalidateQueries({
          queryKey: orpc.conversationIntelligenceAPI.get.key({ input }),
        })
        state.scheduleConversationHeadRefresh(workspaceId)
      }, 500)
    })
    return () => {
      unsubscribe()
      clearTimeout(timer)
    }
  }, [store, cache, workspaceId, conversationId])
  useEffect(() => {
    const changed =
      previous.current !== undefined && previous.current !== latest
    previous.current = latest
    if (!(changed && query.data && store)) {
      return
    }
    const input = { workspaceId, id: conversationId }
    const api = orpc.conversationIntelligenceAPI
    for (const key of [
      api.listIssues.key({ input }),
      api.listHistory.key({ input }),
      api.listVersions.key({ input }),
      api.getIssue.key({ input }),
      api.listIssueEvents.key({ input }),
    ]) {
      cache.invalidateQueries({ queryKey: key })
    }
    store?.getState().scheduleConversationHeadRefresh(workspaceId)
  }, [cache, conversationId, workspaceId, store, latest, query.data])
  const [selected, setSelected] = useState<string | null>(null)
  const historical = useQuery(
    orpc.conversationIntelligenceAPI.getAnalysis.queryOptions({
      input: { workspaceId, id: conversationId, analysisId: selected ?? "0" },
      enabled: !!selected,
      staleTime: 0,
    }),
  )
  const [previewState, setPreviewState] = useState<IntelligenceResource | null>(
    null,
  )
  if (query.isError) {
    return (
      <div className="space-y-2 p-3 text-sm" role="alert">
        <p>{t(intelligenceErrorKey(query.error))}</p>
        <Button onClick={() => query.refetch()} variant="outline">
          {t("reload")}
        </Button>
      </div>
    )
  }
  if (!query.data) {
    return <Skeleton className="m-3 h-40" />
  }
  const state = query.data
  let analysis = state.analysis
  if (selected) {
    analysis = historical.isError ? null : (historical.data ?? null)
  }
  let statusKey: (typeof stateKeys)[keyof typeof stateKeys] | "empty" =
    "disabled"
  if (state.enabled) {
    statusKey = state.episode ? stateKeys[state.episode.jobState] : "empty"
  }
  return (
    <div className="min-w-0 space-y-3 p-3 text-sm [overflow-wrap:anywhere]">
      {selected && (
        <div role="status">
          <Button onClick={() => setSelected(null)} variant="link">
            {t("latest")}
          </Button>
          {historical.isPending && <Skeleton className="h-20" />}
          {historical.isError && (
            <p role="alert">
              {t("sourceUnavailable")}{" "}
              <Button onClick={() => historical.refetch()} variant="link">
                {t("reload")}
              </Button>
            </p>
          )}
          {state.analysis?.id !== selected && (
            <p className="text-muted-foreground text-xs">
              {t("historicalHint")}
            </p>
          )}
        </div>
      )}
      {!selected &&
        (!analysis ||
          statusKey !== "completed" ||
          state.stale ||
          state.sourceUnavailable) && (
          <div className="text-muted-foreground text-xs" role="status">
            <Badge variant="secondary">{t(statusKey)}</Badge>
            {state.episode?.errorCode && (
              <p>
                {t(
                  intelligenceErrorKey({
                    data: { reason: state.episode.errorCode },
                  }),
                )}
              </p>
            )}
            {state.stale && <p>{t("stale")}</p>}
            {state.sourceUnavailable && <p>{t("sourceUnavailable")}</p>}
          </div>
        )}
      {!state.enabled && state.canAnalyze && (
        <Link
          className="text-primary underline"
          href={`/space/${workspaceId}/settings/conversation-intelligence`}
        >
          {t("manage")}
        </Link>
      )}
      {state.episode &&
        state.enabled &&
        !selected &&
        state.episode.jobState === "pending" && (
          <p className="text-muted-foreground text-xs">
            {t("due", {
              date: format.dateTime(state.episode.dueAt, {
                dateStyle: "short",
                timeStyle: "short",
              }),
            })}
          </p>
        )}
      {analysis && (
        <>
          <h2 className="font-semibold text-sm">{analysis.output.title}</h2>
          <p className="text-muted-foreground text-xs">
            {format.dateTime(analysis.analyzedAt, {
              dateStyle: "short",
              timeStyle: "short",
            })}{" "}
            · <bdi>{analysis.model}</bdi>
          </p>
          <div className="flex flex-wrap gap-2">
            <Badge variant="secondary">
              {t(outcomes[analysis.output.outcome])}
            </Badge>
            <Badge
              variant={
                analysis.output.priority === "URGENT"
                  ? "destructive"
                  : "outline"
              }
            >
              {t("priority")} · {t(priorities[analysis.output.priority])}
            </Badge>
          </div>
          {analysis.output.nextAction && (
            <section>
              <h3 className="font-medium">{t("nextAction")}</h3>
              <p className="whitespace-pre-wrap break-words">
                {analysis.output.nextAction}
              </p>
            </section>
          )}
        </>
      )}
      <CustomerIssues
        conversationId={conversationId}
        key={`issues-${conversationId}`}
        workspaceId={workspaceId}
      />
      {analysis && (
        <>
          <Accordion defaultValue={["summary"]} multiple>
            <AccordionItem value="summary">
              <AccordionTrigger className="py-2">
                {t("summary")}
              </AccordionTrigger>
              <AccordionContent>
                <p className="whitespace-pre-wrap break-words">
                  {analysis.output.summary}
                </p>
                <EvidenceLinks
                  analysisId={analysis.id}
                  conversationId={conversationId}
                  refs={analysis.output.refs}
                  workspaceId={workspaceId}
                />
              </AccordionContent>
            </AccordionItem>
            {!!analysis.output.intents.length && (
              <AccordionItem value="intents">
                <AccordionTrigger className="py-2">
                  {t("intents")}
                </AccordionTrigger>
                <AccordionContent className="space-y-2">
                  {analysis.output.intents.map((intent) => (
                    <div
                      className="border-s-2 ps-3"
                      key={`${intent.label}-${intent.refs.join("-")}`}
                    >
                      <p className="font-medium">{intent.label}</p>
                      <p>{intent.description}</p>
                      <p className="text-muted-foreground text-xs">
                        {t(outcomes[intent.outcome])}
                      </p>
                      <EvidenceLinks
                        analysisId={analysis.id}
                        conversationId={conversationId}
                        refs={intent.refs}
                        workspaceId={workspaceId}
                      />
                    </div>
                  ))}
                </AccordionContent>
              </AccordionItem>
            )}
          </Accordion>
          <AnalysisDetails
            analysis={analysis}
            conversationId={conversationId}
            workspaceId={workspaceId}
          />
          <p className="text-muted-foreground text-xs">
            {t("coverage", {
              included: analysis.coverage.included,
              total: analysis.coverage.eligible,
            })}
            {analysis.coverage.partial && <> {t("partial")}</>}
          </p>
        </>
      )}
      {state.canAnalyze && !selected && (
        <Button
          className="w-full"
          disabled={
            !(state.enabled && state.episode) ||
            state.sourceUnavailable ||
            state.episode.jobState === "running"
          }
          onClick={() => {
            setPreviewState(state)
          }}
          size="sm"
          variant="outline"
        >
          {t("analyzeNow")}
        </Button>
      )}
      <HistorySelector
        conversationId={conversationId}
        key={`history-${conversationId}`}
        onSelect={setSelected}
        selected={selected}
        workspaceId={workspaceId}
      />
      {previewState && (
        <AnalyzeNowDialog
          conversationId={conversationId}
          key={conversationId}
          onOpenChange={(open) => {
            if (!open) {
              setPreviewState(null)
            }
          }}
          open
          state={previewState}
          workspaceId={workspaceId}
        />
      )}
    </div>
  )
}

function AnalyzeNowDialog({
  state,
  workspaceId,
  conversationId,
  open,
  onOpenChange,
}: {
  state: IntelligenceResource
  workspaceId: string
  conversationId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const t = useTranslations("conversationIntelligence")
  const tc = useTranslations("actions")
  const format = useFormatter()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const invalidate = useInvalidateIntelligence(workspaceId, conversationId)
  const analyze = async () => {
    if (!state.episode) {
      return
    }
    setBusy(true)
    setResult(null)
    try {
      const response = await client.conversationIntelligenceAPI.analyze({
        workspaceId,
        id: conversationId,
        episodeId: state.episode.id,
        expectedSourceRevision: state.episode.sourceRevision,
        expectedSettingsVersion: state.settingsVersion,
      })
      const labels = {
        reused: "reused",
        queued: "queued",
        running: "running",
      } as const
      setResult(t(labels[response.disposition]))
      await invalidate()
    } catch (error) {
      setResult(t(intelligenceErrorKey(error)))
      await invalidate()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("analyzeNow")}</DialogTitle>
          <DialogDescription>{t("manualHint")}</DialogDescription>
        </DialogHeader>
        <p className="text-sm">
          {t("messageCount", {
            count: state.episode?.eligibleMessageCount ?? 0,
          })}
        </p>
        <p className="text-sm">
          {t("coverage", {
            included: state.preview.included,
            total: state.episode?.eligibleMessageCount ?? 0,
          })}
        </p>
        {state.preview.firstMessageAt && state.preview.lastMessageAt && (
          <p className="text-muted-foreground text-xs">
            {format.dateTime(new Date(state.preview.firstMessageAt), {
              dateStyle: "short",
              timeStyle: "short",
            })}
            {" – "}
            {format.dateTime(new Date(state.preview.lastMessageAt), {
              dateStyle: "short",
              timeStyle: "short",
            })}
          </p>
        )}
        <p className="text-muted-foreground text-sm">
          {state.preview.charge === "none" ? t("reused") : t("fees")}
        </p>
        {state.preview.blockedReason && (
          <p role="alert">
            {t(
              intelligenceErrorKey({
                data: { reason: state.preview.blockedReason },
              }),
            )}
          </p>
        )}
        {result && (
          <p className="text-sm" role="status">
            {result}
          </p>
        )}
        <DialogFooter>
          <Button
            disabled={busy}
            onClick={() => onOpenChange(false)}
            variant="outline"
          >
            {tc("cancel")}
          </Button>
          <Button
            disabled={
              busy ||
              !state.episode ||
              !state.enabled ||
              !state.canAnalyze ||
              !!state.preview.blockedReason
            }
            onClick={analyze}
          >
            {busy ? t("running") : t("analyzeNow")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
