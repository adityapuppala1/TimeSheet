/**
 * Ask AI retrieval over AiDocChunk: fetch candidates from MySQL, rank them in the app.
 *
 * THE ACCESS FILTER IS PART OF THE FETCH. `docAccessWhere` is ANDed into every candidate query, so a
 * chunk the asker may not see is never loaded, never scored and never counted in BM25's document
 * frequencies. Ranking first and filtering after would let a hidden ticket push a visible one out of
 * the top 8 (and leak through "fewer results than asked").
 *   - TICKET / TICKET_COMMENT: the ticket's project must be in ticketProjectScope(req) — the rule
 *     search_tickets and the Tickets page use. Unrestricted roles see every project. Comments carry
 *     no visibility flag of their own in this schema (no internal/private notes): whoever may open
 *     the ticket may read its comments, so the same project rule covers them.
 *   - HELP_ARTICLE: only the articles visibleHelpArticles(role, modules) returns — the same rule as the Help
 *     page and help_articles, so an admin-only article never reaches an employee.
 * Tenant isolation is the database: `prisma` resolves to the active tenant's own client.
 *
 * Candidates come from the FULLTEXT index (Prisma `search`), falling back to LIKE when the full-text
 * query errors or finds nothing (short words, stopwords). When the workspace has an embeddings
 * provider, recently-embedded chunks inside the same access filter join the pool and a cosine score
 * is blended in; otherwise ranking is lexical only.
 */
import type { Prisma } from "@prisma/client";
import { visibleHelpArticles, type RoleName } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { ticketProjectScope } from "./ticket.service.js";
import { decodeEmbedding, rankCandidates, tokenize } from "./ai-doc-rank.js";
import { embedTexts } from "./ai-doc-embeddings.js";
import { hasModule } from "./module-access.service.js";
import { helpModulesFor } from "./help-modules.js";

export const DOC_SOURCE_TYPES = ["TICKET", "TICKET_COMMENT", "HELP_ARTICLE"] as const;
export type DocSourceType = (typeof DOC_SOURCE_TYPES)[number];
export const MAX_DOC_RESULTS = 8;
const CANDIDATES = 200;
const SEMANTIC_CANDIDATES = 300;

export interface DocSearchContext {
  req: { user: { id: string; role: string; permissions: string[]; deniedModules?: readonly string[] } };
  /** As in AiChatToolContext. */
  hrData?: boolean;
}

export interface DocHit {
  id: string;
  sourceType: DocSourceType;
  sourceId: string;
  parentId: string | null;
  title: string;
  text: string;
  score: number;
}

/** The visibility rule as a where fragment — exported so the access test can pin it. */
export async function docAccessWhere(ctx: DocSearchContext): Promise<Prisma.AiDocChunkWhereInput> {
  const helpIds = visibleHelpArticles(ctx.req.user.role as RoleName, await helpModulesFor(ctx.req.user)).map((a) => a.id);
  const helpRule: Prisma.AiDocChunkWhereInput = { sourceType: "HELP_ARTICLE", sourceId: { in: helpIds } };
  if (!hasModule(ctx.req.user, "tickets.items")) return helpRule;
  const scope = await ticketProjectScope(ctx.req);
  const ticketRule: Prisma.AiDocChunkWhereInput = {
    sourceType: { in: ["TICKET", "TICKET_COMMENT"] },
    ...(scope.unrestricted ? {} : { projectId: { in: scope.projectIds } })
  };
  return { OR: [helpRule, ticketRule] };
}

const SELECT = { id: true, sourceType: true, sourceId: true, parentId: true, title: true, text: true, embedding: true, embeddingModel: true } as const;
type Row = { id: string; sourceType: string; sourceId: string; parentId: string | null; title: string; text: string; embedding: Uint8Array | null; embeddingModel: string | null };

export async function searchDocuments(ctx: DocSearchContext, input: { query: string; sourceTypes?: DocSourceType[]; limit?: number }): Promise<DocHit[]> {
  const terms = Array.from(new Set(tokenize(input.query))).slice(0, 12);
  if (terms.length === 0) return [];
  const limit = Math.max(1, Math.min(Number(input.limit) || 5, MAX_DOC_RESULTS));
  const types = input.sourceTypes?.length ? input.sourceTypes : [...DOC_SOURCE_TYPES];
  const access = await docAccessWhere(ctx);
  const base: Prisma.AiDocChunkWhereInput[] = [access, { sourceType: { in: types } }];

  let rows: Row[] = [];
  try {
    rows = (await prisma.aiDocChunk.findMany({ where: { AND: [...base, { text: { search: terms.join(" ") } }] }, select: SELECT, take: CANDIDATES })) as Row[];
  } catch {
    rows = [];
  }
  if (rows.length === 0) {
    rows = (await prisma.aiDocChunk.findMany({
      where: { AND: [...base, { OR: terms.slice(0, 6).map((t) => ({ text: { contains: t } })) }] },
      select: SELECT,
      take: CANDIDATES
    })) as Row[];
  }

  const embedded = await embedTexts([input.query], undefined, ctx.hrData === true);
  const queryVector = embedded?.vectors[0] ? Float32Array.from(embedded.vectors[0]) : null;
  if (queryVector && embedded) {
    const semantic = (await prisma.aiDocChunk.findMany({
      where: { AND: [...base, { embeddingModel: embedded.model }] },
      select: SELECT,
      orderBy: { updatedAt: "desc" },
      take: SEMANTIC_CANDIDATES
    })) as Row[];
    const seen = new Set(rows.map((r) => r.id));
    for (const r of semantic) if (!seen.has(r.id)) rows.push(r);
  }

  const candidates = rows.map((r) => ({
    ...r,
    embedding: queryVector && embedded && r.embeddingModel === embedded.model ? decodeEmbedding(r.embedding) : null
  }));
  const ranked = await dropStaleTicketHits(ctx, rankCandidates(input.query, candidates, queryVector, limit));
  return ranked.map((r) => ({
    id: r.id,
    sourceType: r.sourceType as DocSourceType,
    sourceId: r.sourceId,
    parentId: r.parentId,
    title: r.title,
    text: r.text,
    score: Math.round(r.score * 1000) / 1000
  }));
}

/**
 * Defence in depth: the chunk's own projectId could be stale (a ticket moved while indexing was
 * paused). Re-check every ticket hit against the live Ticket row and the asker's scope.
 */
async function dropStaleTicketHits<T extends { sourceType: string; parentId: string | null }>(ctx: DocSearchContext, hits: T[]): Promise<T[]> {
  const parentIds = Array.from(new Set(hits.filter((h) => h.sourceType !== "HELP_ARTICLE").map((h) => h.parentId).filter((id): id is string => Boolean(id))));
  if (parentIds.length === 0) return hits.filter((h) => h.sourceType === "HELP_ARTICLE");
  const scope = await ticketProjectScope(ctx.req);
  const live = await prisma.ticket.findMany({
    where: { id: { in: parentIds }, deletedAt: null, ...(scope.unrestricted ? {} : { projectId: { in: scope.projectIds } }) },
    select: { id: true }
  });
  const ok = new Set(live.map((t) => t.id));
  return hits.filter((h) => h.sourceType === "HELP_ARTICLE" || (h.parentId !== null && ok.has(h.parentId)));
}
