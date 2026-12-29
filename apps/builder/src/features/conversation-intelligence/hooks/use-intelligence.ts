"use client"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"

export function useIntelligenceSettings(workspaceId: string) {
  return useQuery(
    orpc.conversationIntelligenceAPI.getSettings.queryOptions({
      input: { workspaceId },
    }),
  )
}
export function useInvalidateIntelligence() {
  const client = useQueryClient()
  return (throwOnError = false) =>
    client.invalidateQueries(
      {
        queryKey: orpc.conversationIntelligenceAPI.key(),
      },
      { throwOnError },
    )
}
