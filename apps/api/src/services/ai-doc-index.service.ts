/**
 * Keeps AiDocChunk in step with the text Ask AI may search: tickets, their comments, and the help
 * manual from packages/shared.
 *
 * THREE WAYS IN, ONE WRITER:
 *   - a write to Ticket / TicketComment anywhere in the API (the Prisma extension in config/prisma.ts
 *     calls `scheduleTicketReindex`, debounced, in the background);
 *   - the periodic sweep (workers/ai-doc-index.worker.ts) — recently-updated tickets, tickets with no
 *     chunks yet (the backfill), chunks whose ticket is gone, the help manual, and embeddings owed;
 *   - nothing else. Every path ends in `reindexTicket` / `indexHelpArticles`.
 *
 * An unchanged slice is skipped by content hash, so re-indexing a ticket whose description did not
 * move costs one read. A deleted or soft-deleted ticket loses all its chunks, comments included.
 *
 * Does nothing unless the workspace has AI on AND document search on: no chunks are kept for a
 * workspace that never asked for the feature.
 */
import { HELP_ARTICLES } from "@timesheet/shared";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { tenantContext } from "../config/tenant-context.js";
import { runInBackground } from "../utils/run-in-background.js";
import { chunkText, contentHash, encodeEmbedding } from "./ai-doc-rank.js";
import { currentEmbeddingModel, embedTexts } from "./ai-doc-embeddings.js";
import { getGlobalAISettings } from "./ai.service.js";

type SourceType = "TICKET" | "TICKET_COMMENT" | "HELP_ARTICLE";

export interface IndexStats {
  written: number;
  skipped: number;
  deleted: number;
}

const zero = (): IndexStats => ({ written: 0, skipped: 0, deleted: 0 });
const add = (a: IndexStats, b: IndexStats): IndexStats => ({ written: a.written + b.written, skipped: a.skipped + b.skipped, deleted: a.deleted + b.deleted });

/** Rich-text bodies (TipTap HTML) are indexed as their words, not their markup. */
export function plainText(raw: string | null | undefined): string {
  return (raw ?? "")
    .replace(/<[^>]{0,500}>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

export async function documentSearchOn(): Promise<boolean> {
  const s = await getGlobalAISettings();
  return s.aiEnabled === true && s.documentSearchEnabled === true;
}

/**
 * Writes one source's slices. Hash-equal slices with the same title and project are left alone;
 * changed ones are rewritten and lose their embedding (the sweep re-embeds them); slices past the
 * new end are deleted.
 */
export async function indexSource(input: { sourceType: SourceType; sourceId: string; parentId: string | null; projectId: string | null; title: string; text: string }): Promise<IndexStats> {
  const stats = zero();
  const chunks = chunkText(input.text);
  const title = input.title.slice(0, 300);
  const existing = await prisma.aiDocChunk.findMany({
    where: { sourceType: input.sourceType, sourceId: input.sourceId },
    select: { id: true, chunkIndex: true, contentHash: true, title: true, projectId: true, parentId: true }
  });
  const byIndex = new Map(existing.map((row) => [row.chunkIndex, row]));
  for (let i = 0; i < chunks.length; i++) {
    const hash = contentHash(chunks[i]);
    const row = byIndex.get(i);
    if (row && row.contentHash === hash && row.title === title && row.projectId === input.projectId && row.parentId === input.parentId) {
      stats.skipped++;
      continue;
    }
    const textChanged = !row || row.contentHash !== hash;
    try {
      await prisma.aiDocChunk.upsert({
        where: { sourceType_sourceId_chunkIndex: { sourceType: input.sourceType, sourceId: input.sourceId, chunkIndex: i } },
        create: { sourceType: input.sourceType, sourceId: input.sourceId, parentId: input.parentId, projectId: input.projectId, chunkIndex: i, title, text: chunks[i], contentHash: hash },
        update: { parentId: input.parentId, projectId: input.projectId, title, text: chunks[i], contentHash: hash, ...(textChanged ? { embedding: null, embeddingModel: null } : {}) }
      });
    } catch (err) {
      // A concurrent reindex (write hook + sweep) created the same row first: it wrote the same content.
      if ((err as { code?: string } | null)?.code === "P2002") continue;
      throw err;
    }
    stats.written++;
  }
  const stale = existing.filter((row) => row.chunkIndex >= chunks.length).map((row) => row.id);
  if (stale.length > 0) stats.deleted += (await prisma.aiDocChunk.deleteMany({ where: { id: { in: stale } } })).count;
  return stats;
}

/** A ticket and every comment on it. Gone or soft-deleted means every chunk of it goes too. */
export async function reindexTicket(ticketId: string): Promise<IndexStats> {
  const ticket = await prisma.ticket.findUnique({
    where: { id: ticketId },
    select: { id: true, key: true, title: true, description: true, projectId: true, deletedAt: true, comments: { select: { id: true, body: true } } }
  });
  if (!ticket || ticket.deletedAt) {
    const res = await prisma.aiDocChunk.deleteMany({
      where: { OR: [{ sourceType: "TICKET", sourceId: ticketId }, { sourceType: "TICKET_COMMENT", parentId: ticketId }] }
    });
    return { ...zero(), deleted: res.count };
  }
  const label = `[${ticket.key}] ${ticket.title}`;
  let stats = await indexSource({
    sourceType: "TICKET",
    sourceId: ticket.id,
    parentId: ticket.id,
    projectId: ticket.projectId,
    title: label,
    text: [ticket.title, plainText(ticket.description)].join("\n")
  });
  for (const comment of ticket.comments) {
    stats = add(stats, await indexSource({ sourceType: "TICKET_COMMENT", sourceId: comment.id, parentId: ticket.id, projectId: ticket.projectId, title: label, text: plainText(comment.body) }));
  }
  const gone = await prisma.aiDocChunk.deleteMany({
    where: { sourceType: "TICKET_COMMENT", parentId: ticket.id, sourceId: { notIn: ticket.comments.map((c) => c.id) } }
  });
  stats.deleted += gone.count;
  return stats;
}

export function helpArticleText(a: (typeof HELP_ARTICLES)[number]): string {
  return [a.title, `Where: ${a.where}`, `When: ${a.when}`, ...a.steps, a.notes ?? ""].join("\n");
}

/** The manual is the same in every workspace; each tenant database keeps its own copy of the chunks. */
export async function indexHelpArticles(): Promise<IndexStats> {
  let stats = zero();
  for (const article of HELP_ARTICLES) {
    stats = add(stats, await indexSource({ sourceType: "HELP_ARTICLE", sourceId: article.id, parentId: article.id, projectId: null, title: article.title, text: helpArticleText(article) }));
  }
  const removed = await prisma.aiDocChunk.deleteMany({ where: { sourceType: "HELP_ARTICLE", sourceId: { notIn: HELP_ARTICLES.map((a) => a.id) } } });
  stats.deleted += removed.count;
  return stats;
}

const EMBED_BATCH = 64;

/**
 * Embeds up to one batch of chunks that have no vector, or a vector from a model other than the
 * workspace's current one (the model was changed in Settings → AI). No-op (and no error) without an
 * embeddings provider.
 */
export async function embedPendingChunks(): Promise<number> {
  const model = await currentEmbeddingModel();
  const rows = await prisma.aiDocChunk.findMany({
    where: { OR: [{ embedding: null }, { embeddingModel: null }, { embeddingModel: { not: model } }] },
    select: { id: true, text: true },
    take: EMBED_BATCH
  });
  if (rows.length === 0) return 0;
  const result = await embedTexts(rows.map((r) => r.text), model);
  if (!result) return 0;
  for (let i = 0; i < rows.length; i++) {
    await prisma.aiDocChunk.update({ where: { id: rows[i].id }, data: { embedding: encodeEmbedding(result.vectors[i]), embeddingModel: result.model } });
  }
  return rows.length;
}

const RECENT_MS = 30 * 60_000;
const BACKFILL_BATCH = 200;

/**
 * The embeddings model changed: every stored vector is marked stale (cleared, with its model) so no
 * ranking can ever compare vectors of two models, and the sweep re-embeds them with the new one.
 * The chunk text stays, so word matching keeps working while the vectors are rebuilt.
 */
export async function markEmbeddingsStale(): Promise<number> {
  return (await prisma.aiDocChunk.updateMany({ where: { NOT: { embeddingModel: null } }, data: { embedding: null, embeddingModel: null } })).count;
}

/** Runs one sweep for the active tenant now, in the background (the cron continues a long re-embed). */
export function triggerDocReindex(): void {
  const ctx = tenantContext.getStore();
  if (!ctx) return;
  runInBackground(
    tenantContext.run(ctx, async () => {
      await sweepDocIndex();
    }),
    "ai-doc-index"
  );
}

/**
 * After a Settings → AI save: when the embeddings model actually changed, mark every vector stale and
 * start the re-index. Returns whether it did. Saving the same model again costs nothing.
 */
export async function onEmbeddingModelSaved(previous: string, next: string | undefined): Promise<boolean> {
  if (next === undefined || next === previous) return false;
  await markEmbeddingsStale();
  if (await documentSearchOn()) triggerDocReindex();
  return true;
}

/** Deletes every chunk in the active tenant. Called when document search or AI is switched off. */
export async function purgeDocIndex(): Promise<number> {
  return (await prisma.aiDocChunk.deleteMany({})).count;
}

/** One sweep tick for the active tenant. Bounded per tick; the next tick continues a long backfill. */
export async function sweepDocIndex(now: Date = new Date()): Promise<IndexStats & { tickets: number; embedded: number }> {
  if (!(await documentSearchOn())) {
    // Off means empty: chunks kept while off would go stale (a ticket moved project) and leak on re-enable.
    const purged = await purgeDocIndex();
    return { ...zero(), deleted: purged, tickets: 0, embedded: 0 };
  }
  let stats = await indexHelpArticles();
  const since = new Date(now.getTime() - RECENT_MS);
  const [recentTickets, recentComments, missing, orphaned] = await Promise.all([
    prisma.ticket.findMany({ where: { updatedAt: { gte: since } }, select: { id: true }, take: BACKFILL_BATCH }),
    prisma.ticketComment.findMany({ where: { updatedAt: { gte: since } }, select: { ticketId: true }, take: BACKFILL_BATCH }),
    // The backfill: live tickets with no TICKET chunk at all. Every live ticket gets at least one
    // (its title is never empty), so this set shrinks to zero and stays there.
    prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT t.id FROM Ticket t
      LEFT JOIN AiDocChunk c ON c.sourceType = 'TICKET' AND c.sourceId = t.id
      WHERE t.deletedAt IS NULL AND c.id IS NULL
      LIMIT ${BACKFILL_BATCH}`),
    prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT DISTINCT c.parentId AS id FROM AiDocChunk c
      LEFT JOIN Ticket t ON t.id = c.parentId
      LEFT JOIN TicketComment tc ON c.sourceType = 'TICKET_COMMENT' AND tc.id = c.sourceId
      WHERE c.sourceType IN ('TICKET', 'TICKET_COMMENT')
        AND (t.id IS NULL OR t.deletedAt IS NOT NULL OR (c.sourceType = 'TICKET_COMMENT' AND tc.id IS NULL))
      LIMIT ${BACKFILL_BATCH}`)
  ]);
  const ids = new Set<string>([...recentTickets.map((t) => t.id), ...recentComments.map((c) => c.ticketId), ...missing.map((r) => r.id), ...orphaned.map((r) => r.id)]);
  for (const id of ids) stats = add(stats, await reindexTicket(id));
  const embedded = await embedPendingChunks();
  return { ...stats, tickets: ids.size, embedded };
}

// ── Write hook: debounced, per tenant, in the background ────────────────────────────────────────
const DEBOUNCE_MS = 2_000;
const pending = new Map<string, { ticketIds: Set<string>; timer: NodeJS.Timeout }>();

/**
 * Called by the Prisma extension after any single-row write to Ticket or TicketComment. Waits a
 * moment (so a transaction has committed and a burst of writes collapses into one pass), then
 * re-indexes in the same tenant's context. Failures are logged, never thrown into the request.
 * Bulk writes (updateMany) carry no ids; the sweep picks those up within its window.
 */
export function scheduleTicketReindex(ticketId: string): void {
  const ctx = tenantContext.getStore();
  if (!ctx || !ticketId) return;
  const entry = pending.get(ctx.orgId);
  if (entry) {
    entry.ticketIds.add(ticketId);
    return;
  }
  const ticketIds = new Set([ticketId]);
  const timer = setTimeout(() => {
    pending.delete(ctx.orgId);
    runInBackground(
      tenantContext.run(ctx, async () => {
        if (!(await documentSearchOn())) return;
        for (const id of ticketIds) await reindexTicket(id);
      }),
      "ai-doc-index"
    );
  }, DEBOUNCE_MS);
  timer.unref?.();
  pending.set(ctx.orgId, { ticketIds, timer });
}
