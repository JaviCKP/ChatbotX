import { and, db, eq, inArray, sql } from "../../client"
import type { IntelligenceOutput } from "../../partials/conversation-intelligence"
import {
  conversationAnalysisModel as analysis,
  conversationModel as conversation,
  conversationEpisodeModel as episode,
} from "../../schema"

export type IntelligenceFilters = {
  intelligenceOutcomes?: IntelligenceOutput["outcome"][]
  intelligencePriorities?: IntelligenceOutput["priority"][]
  needsAttention?: boolean
}

export const intelligenceSnapshotRepository = {
  candidates(
    workspaceId: string,
    filters: IntelligenceFilters,
    options: {
      conversationIds?: string[]
      scope?: Record<string, unknown>
    } = {},
  ) {
    return db
      .select({
        episode: {
          workspaceId: episode.workspaceId,
          conversationId: episode.conversationId,
          sourceRevision: episode.sourceRevision,
        },
        analysis: {
          id: analysis.id,
          sources: analysis.sources,
          settingsVersion: analysis.settingsVersion,
          sourceRevision: analysis.sourceRevision,
          output: sql<
            Pick<IntelligenceOutput, "outcome" | "priority">
          >`jsonb_build_object('outcome',${analysis.output}->'outcome','priority',${analysis.output}->'priority')`,
        },
      })
      .from(episode)
      .innerJoin(
        conversation,
        and(
          eq(conversation.id, episode.conversationId),
          eq(conversation.workspaceId, episode.workspaceId),
        ),
      )
      .innerJoin(
        analysis,
        and(
          eq(analysis.workspaceId, episode.workspaceId),
          eq(analysis.episodeId, episode.id),
          eq(analysis.id, episode.latestAnalysisId),
        ),
      )
      .where(
        and(
          eq(episode.workspaceId, workspaceId),
          options.scope
            ? sql`${episode.conversationId} IN (${db.query.conversationModel.findMany({ columns: { id: true }, where: { AND: [{ workspaceId }, options.scope] } }).getSQL()})`
            : undefined,
          options.conversationIds
            ? inArray(episode.conversationId, options.conversationIds)
            : undefined,
          sql`NOT EXISTS (SELECT 1 FROM "ConversationEpisode" newer WHERE newer."workspaceId" = ${episode.workspaceId} AND newer."conversationId" = ${episode.conversationId} AND (newer."activationVersion",newer."startedAt",newer.id) > (${episode.activationVersion},${episode.startedAt},${episode.id}))`,
          filters.intelligenceOutcomes?.length
            ? inArray(
                sql`${analysis.output}->>'outcome'`,
                filters.intelligenceOutcomes,
              )
            : undefined,
          filters.intelligencePriorities?.length
            ? inArray(
                sql`${analysis.output}->>'priority'`,
                filters.intelligencePriorities,
              )
            : undefined,
          filters.needsAttention
            ? sql`${analysis.output}->>'priority' IN ('URGENT', 'HIGH', 'MEDIUM', 'LOW')`
            : undefined,
        ),
      )
      .orderBy(episode.id)
      .limit(5001)
  },
}
