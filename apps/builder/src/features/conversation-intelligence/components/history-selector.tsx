"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useInfiniteQuery } from "@tanstack/react-query"
import { useFormatter, useTranslations } from "next-intl"
import { useState } from "react"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import { outcomes } from "../lib/labels"

export function HistorySelector({
  workspaceId,
  conversationId,
  selected,
  onSelect,
}: {
  workspaceId: string
  conversationId: string
  selected: string | null
  onSelect: (id: string | null) => void
}) {
  const t = useTranslations("conversationIntelligence")
  const format = useFormatter()
  const [open, setOpen] = useState(false)
  const [episodeId, setEpisodeId] = useState<string | null>(null)
  const history = useInfiniteQuery({
    enabled: open,
    staleTime: 0,
    queryKey: orpc.conversationIntelligenceAPI.listHistory.key({
      input: { workspaceId, id: conversationId },
    }),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      client.conversationIntelligenceAPI.listHistory({
        workspaceId,
        id: conversationId,
        before: pageParam,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  })
  const versions = useInfiniteQuery({
    queryKey: orpc.conversationIntelligenceAPI.listVersions.key({
      input: { workspaceId, id: conversationId, episodeId: episodeId ?? "0" },
    }),
    initialPageParam: undefined as string | undefined,
    enabled: open && !!episodeId,
    staleTime: 0,
    queryFn: ({ pageParam }) =>
      client.conversationIntelligenceAPI.listVersions({
        workspaceId,
        id: conversationId,
        episodeId: episodeId ?? "0",
        before: pageParam,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  })
  return (
    <details
      className="min-w-0 border-t py-2"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        {t("analysisHistory")}
      </summary>
      {history.isLoading && <Skeleton className="h-10" />}
      {history.data?.pages[0]?.items.length === 0 && <p>{t("empty")}</p>}
      {history.isError ? (
        <Button onClick={() => history.refetch()} variant="outline">
          {t("reload")}
        </Button>
      ) : null}
      <div className="max-h-48 space-y-1 overflow-y-auto">
        {!history.isError &&
          history.data?.pages
            .flatMap((page) => page.items)
            .map((episode) => (
              <Button
                className="h-auto w-full min-w-0 justify-start whitespace-normal text-start"
                key={episode.id}
                onClick={() => setEpisodeId(episode.id)}
                variant={episodeId === episode.id ? "secondary" : "ghost"}
              >
                {episode.title && `${episode.title} · `}
                {episode.outcome && `${t(outcomes[episode.outcome])} · `}
                {format.dateTime(episode.startedAt, {
                  dateStyle: "short",
                  timeStyle: "short",
                })}
              </Button>
            ))}
        {history.hasNextPage && (
          <Button
            disabled={history.isFetchingNextPage}
            onClick={() => history.fetchNextPage()}
            variant="outline"
          >
            {t("loadMore")}
          </Button>
        )}
      </div>
      {episodeId && (
        <div className="mt-2 max-h-48 space-y-1 overflow-y-auto border-t pt-2">
          {versions.isLoading && <Skeleton className="h-10" />}
          {versions.isError && (
            <Button onClick={() => versions.refetch()} variant="outline">
              {t("reload")}
            </Button>
          )}
          {!versions.isError &&
            versions.data?.pages
              .flatMap((page) => page.items)
              .map((version) => (
                <Button
                  className="w-full justify-start"
                  key={version.id}
                  onClick={() => onSelect(version.id)}
                  variant={selected === version.id ? "secondary" : "ghost"}
                >
                  {t("version", { number: version.versionNo })} ·{" "}
                  {format.dateTime(version.analyzedAt, {
                    dateStyle: "short",
                    timeStyle: "short",
                  })}
                </Button>
              ))}
          {versions.data?.pages[0]?.items.length === 0 && <p>{t("empty")}</p>}
          {versions.hasNextPage && (
            <Button
              disabled={versions.isFetchingNextPage}
              onClick={() => versions.fetchNextPage()}
              variant="outline"
            >
              {t("loadMore")}
            </Button>
          )}
        </div>
      )}
    </details>
  )
}
