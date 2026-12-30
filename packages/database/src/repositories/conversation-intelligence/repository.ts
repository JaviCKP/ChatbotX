import {
  and,
  asc,
  type DatabaseClient,
  db,
  desc,
  eq,
  inArray,
  isNull,
  lt,
  sql,
  type Transaction,
} from "../../client"
import {
  conversationAnalysisModel as analysis,
  conversationEpisodeModel as episode,
  conversationIntelligenceSettingModel as setting,
  whatsappCallModel,
  workspaceModel,
} from "../../schema"

type SettingInsert = typeof setting.$inferInsert
type EpisodeInsert = typeof episode.$inferInsert
type AnalysisInsert = typeof analysis.$inferInsert

function required<T>(rows: T[]): T {
  const value = rows.at(0)
  if (!value) {
    throw new Error("Conversation intelligence write returned no row")
  }
  return value
}

export const conversationIntelligenceRepository = {
  /** Serialize settings, ingestion, claims and commits, never a model call. */
  locked<T>(
    workspaceId: string,
    run: (tx: Transaction) => Promise<T>,
  ): Promise<T> {
    return db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`conversation-intelligence:${workspaceId}`}, 0))`,
      )
      await tx
        .select({ id: workspaceModel.id })
        .from(workspaceModel)
        .where(eq(workspaceModel.id, workspaceId))
        .for("share")
      return run(tx)
    })
  },
  workspace(workspaceId: string, tx: DatabaseClient = db) {
    return tx.query.workspaceModel.findFirst({ where: { id: workspaceId } })
  },
  async hasActiveLease(workspaceId: string, tx: DatabaseClient) {
    const rows = await tx
      .select({ id: episode.id })
      .from(episode)
      .where(
        and(
          eq(episode.workspaceId, workspaceId),
          sql`(${episode.processingSnapshot}->>'until')::timestamptz > now()`,
        ),
      )
      .limit(1)
    return rows.length > 0
  },
  manualToken(workspaceId: string, id: string) {
    return db.query.workspaceApiTokenModel.findFirst({
      where: { id, workspaceId },
      columns: { permission: true, scopes: true },
    })
  },
  manualAccountToken(id: string) {
    return db.query.accountApiTokenModel.findFirst({
      where: { id },
      columns: {
        userId: true,
        expiresAt: true,
        permission: true,
        scopes: true,
      },
    })
  },
  call(workspaceId: string, id: string, tx: DatabaseClient) {
    return tx.query.whatsappCallModel.findFirst({ where: { id, workspaceId } })
  },
  async updateCall(
    workspaceId: string,
    id: string,
    data: Partial<typeof whatsappCallModel.$inferInsert>,
    tx: DatabaseClient,
  ) {
    await tx
      .update(whatsappCallModel)
      .set(data)
      .where(
        and(
          eq(whatsappCallModel.workspaceId, workspaceId),
          eq(whatsappCallModel.id, id),
        ),
      )
  },
  sourceAvailable(
    workspaceId: string,
    inboxId: string,
    tx: DatabaseClient = db,
  ) {
    return tx.query.inboxModel.findFirst({
      where: { id: inboxId, workspaceId, status: "connected" },
      columns: { id: true },
    })
  },
  enabled(workspaceId: string) {
    return db.query.conversationIntelligenceSettingModel.findFirst({
      where: { workspaceId, enabled: true },
      columns: { enabledAt: true },
    })
  },
  async settings(workspaceId: string, tx: DatabaseClient = db) {
    return (
      (
        await tx
          .select()
          .from(setting)
          .where(eq(setting.workspaceId, workspaceId))
          .limit(1)
      ).at(0) ?? null
    )
  },
  async saveSettings(data: SettingInsert, tx: DatabaseClient) {
    return required(
      await tx
        .insert(setting)
        .values(data)
        .onConflictDoUpdate({ target: setting.workspaceId, set: data })
        .returning(),
    )
  },
  async current(
    workspaceId: string,
    conversationId: string,
    tx: DatabaseClient = db,
  ) {
    return (
      (
        await tx
          .select()
          .from(episode)
          .where(
            and(
              eq(episode.workspaceId, workspaceId),
              eq(episode.conversationId, conversationId),
            ),
          )
          .orderBy(
            desc(episode.activationVersion),
            desc(episode.startedAt),
            desc(episode.id),
          )
          .limit(1)
      ).at(0) ?? null
    )
  },
  episodeAt(
    workspaceId: string,
    conversationId: string,
    activationVersion: number,
    at: Date,
    tx: DatabaseClient = db,
  ) {
    return tx
      .select({
        id: episode.id,
        lastEligibleAt: episode.lastEligibleAt,
        closedAt: episode.closedAt,
      })
      .from(episode)
      .where(
        and(
          eq(episode.workspaceId, workspaceId),
          eq(episode.conversationId, conversationId),
          eq(episode.activationVersion, activationVersion),
          sql`${episode.startedAt} <= ${at}`,
        ),
      )
      .orderBy(desc(episode.startedAt), desc(episode.id))
      .limit(1)
  },
  episodesById(workspaceId: string, ids: string[], tx: DatabaseClient = db) {
    return tx
      .select()
      .from(episode)
      .where(
        and(eq(episode.workspaceId, workspaceId), inArray(episode.id, ids)),
      )
  },
  analysesById(workspaceId: string, ids: string[], tx: DatabaseClient = db) {
    return tx
      .select()
      .from(analysis)
      .where(
        and(eq(analysis.workspaceId, workspaceId), inArray(analysis.id, ids)),
      )
  },
  async episode(workspaceId: string, id: string, tx: DatabaseClient = db) {
    return (
      (
        await tx
          .select()
          .from(episode)
          .where(and(eq(episode.workspaceId, workspaceId), eq(episode.id, id)))
          .limit(1)
      ).at(0) ?? null
    )
  },
  episodes(workspaceId: string, conversationId: string, before?: string) {
    return db
      .select()
      .from(episode)
      .where(
        and(
          eq(episode.workspaceId, workspaceId),
          eq(episode.conversationId, conversationId),
          before ? lt(episode.id, before) : undefined,
        ),
      )
      .orderBy(desc(episode.id))
      .limit(21)
  },
  versions(workspaceId: string, episodeId: string, before?: string) {
    return db
      .select()
      .from(analysis)
      .where(
        and(
          eq(analysis.workspaceId, workspaceId),
          eq(analysis.episodeId, episodeId),
          before ? lt(analysis.id, before) : undefined,
        ),
      )
      .orderBy(desc(analysis.id))
      .limit(21)
  },
  analysis(workspaceId: string, id: string) {
    return db.query.conversationAnalysisModel.findFirst({
      where: { workspaceId, id },
    })
  },
  async insertEpisode(data: EpisodeInsert, tx: DatabaseClient) {
    return required(await tx.insert(episode).values(data).returning())
  },
  async updateEpisode(
    workspaceId: string,
    id: string,
    data: Partial<EpisodeInsert>,
    tx: DatabaseClient,
  ) {
    return required(
      await tx
        .update(episode)
        .set(data)
        .where(and(eq(episode.workspaceId, workspaceId), eq(episode.id, id)))
        .returning(),
    )
  },
  async disable(workspaceId: string, tx: DatabaseClient) {
    // No mass rewrite needed on disable: authoritative Setting fences jobs.
    // Open episodes are closed lazily on the next activation's first message.
    await tx
      .update(setting)
      .set({ enabled: false, version: sql`${setting.version} + 1` })
      .where(eq(setting.workspaceId, workspaceId))
  },
  async latest(
    workspaceId: string,
    episodeId: string,
    id: string,
    tx: DatabaseClient = db,
  ) {
    return (
      (
        await tx
          .select()
          .from(analysis)
          .where(
            and(
              eq(analysis.workspaceId, workspaceId),
              eq(analysis.episodeId, episodeId),
              eq(analysis.id, id),
            ),
          )
          .limit(1)
      ).at(0) ?? null
    )
  },
  async insertAnalysis(data: AnalysisInsert, tx: DatabaseClient) {
    return required(await tx.insert(analysis).values(data).returning())
  },
  async nextVersion(episodeId: string, tx: DatabaseClient) {
    const [row] = await tx
      .select({
        value: sql<number>`coalesce(max(${analysis.versionNo}), 0) + 1`,
      })
      .from(analysis)
      .where(eq(analysis.episodeId, episodeId))
    return Number(row?.value ?? 1)
  },
  recoverySettings(limit = 10) {
    return db
      .select()
      .from(setting)
      .orderBy(
        sql`coalesce(${setting.reconciledAt}, ${setting.createdAt})`,
        setting.id,
      )
      .limit(limit)
  },
  async checkpoint(
    workspaceId: string,
    version: number,
    data: Partial<SettingInsert>,
    previous: Date | null,
  ) {
    await db
      .update(setting)
      .set(data)
      .where(
        and(
          eq(setting.workspaceId, workspaceId),
          eq(setting.version, version),
          previous
            ? eq(setting.reconciledAt, previous)
            : isNull(setting.reconciledAt),
        ),
      )
  },
  retentionPage(workspaceId: string, after: string | null) {
    return db
      .select()
      .from(analysis)
      .where(
        and(
          eq(analysis.workspaceId, workspaceId),
          after ? sql`${analysis.id} > ${after}::bigint` : undefined,
        ),
      )
      .orderBy(asc(analysis.id))
      .limit(50)
  },
  async deleteAnalysis(workspaceId: string, id: string, tx: DatabaseClient) {
    await tx
      .delete(analysis)
      .where(and(eq(analysis.workspaceId, workspaceId), eq(analysis.id, id)))
    await tx
      .update(episode)
      .set({ latestAnalysisId: null })
      .where(
        and(
          eq(episode.workspaceId, workspaceId),
          eq(episode.latestAnalysisId, id),
        ),
      )
  },
  expired(limit = 100) {
    return db
      .select()
      .from(episode)
      .where(
        and(
          eq(episode.jobState, "running"),
          sql`coalesce((${episode.processingSnapshot}->>'until')::timestamptz,'-infinity') <= now()`,
        ),
      )
      .orderBy(episode.dueAt, episode.id)
      .limit(limit)
  },
  due(limit = 100) {
    return (
      db
        .select({ episode })
        .from(episode)
        .innerJoin(setting, eq(setting.workspaceId, episode.workspaceId))
        .where(
          and(
            eq(setting.enabled, true),
            eq(episode.activationVersion, setting.activationVersion),
            sql`${episode.attempts} < 3`,
            sql`coalesce((${episode.processingSnapshot}->>'until')::timestamptz,'-infinity') <= now()`,
            sql`(${episode.settingsVersion} <> ${setting.version} OR ${episode.dueAt} <= ${new Date()})`,
            sql`(${episode.jobState} in ('pending', 'running') OR (${episode.jobState} = 'failed' AND ${episode.attempts} < 3))`,
          ),
        )
        // Serve one due episode per workspace before returning to a busy workspace.
        .orderBy(
          sql`row_number() over (partition by ${episode.workspaceId} order by ${episode.dueAt}, ${episode.id})`,
          episode.dueAt,
          episode.id,
        )
        .limit(limit)
    )
  },
  async deferBlocked(
    job: Pick<
      typeof episode.$inferSelect,
      "workspaceId" | "sourceRevision" | "settingsVersion"
    > & { episodeId: string },
  ) {
    await db
      .update(episode)
      .set({ dueAt: new Date(Date.now() + 15 * 60_000) })
      .where(
        and(
          eq(episode.workspaceId, job.workspaceId),
          eq(episode.id, job.episodeId),
          eq(episode.sourceRevision, job.sourceRevision),
          eq(episode.settingsVersion, job.settingsVersion),
          isNull(episode.processingSnapshot),
          sql`${episode.jobState} IN ('pending','failed') AND ${episode.dueAt} <= now()`,
        ),
      )
  },
}
