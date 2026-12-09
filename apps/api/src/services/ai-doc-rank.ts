/**
 * The pure half of Ask AI retrieval: cutting text into chunks, hashing them, and ranking candidates.
 * No Prisma, no network — so every rule here is unit-tested directly (ai-doc-search.test.ts).
 *
 * WHY BM25 IN THE APP: the database is MySQL, so there is no vector index and FULLTEXT's own
 * relevance number is not comparable across queries. MySQL only FETCHES candidates (already
 * access-filtered); this file scores them. Document frequencies come from the candidate set, which is
 * the usual re-ranking approximation and good enough for a top-8.
 */
import { createHash } from "node:crypto";

export const CHUNK_SIZE = 800;
export const CHUNK_OVERLAP = 120;

/** Collapse whitespace so a re-save that only changed line endings hashes the same. */
export function normaliseText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * ~800-character slices with ~120 characters of overlap, broken at a space where one is near the
 * end so a word is never cut in half. Empty input gives no chunks.
 */
export function chunkText(raw: string, size = CHUNK_SIZE, overlap = CHUNK_OVERLAP): string[] {
  const text = normaliseText(raw);
  if (!text) return [];
  if (text.length <= size) return [text];
  const out: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + size, text.length);
    if (end < text.length) {
      const space = text.lastIndexOf(" ", end);
      if (space > start + size / 2) end = space;
    }
    out.push(text.slice(start, end).trim());
    if (end >= text.length) break;
    // Start the overlap at a word boundary too, so the next slice never begins mid-word.
    let next = Math.max(end - overlap, start + 1);
    const boundary = text.indexOf(" ", next - 1);
    if (next > 0 && text[next - 1] !== " " && boundary !== -1 && boundary < end) next = boundary + 1;
    start = next;
  }
  return out.filter(Boolean);
}

export function contentHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

const STOPWORDS = new Set(
  "a an and are as at be by for from has have how i in is it its of on or that the this to was were what when where which who why will with my me our we you your do does did can".split(" ")
);

/** Lower-cased letter/number runs, stopwords dropped. Unicode-aware so non-English text still ranks. */
export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

export interface RankCandidate {
  id: string;
  text: string;
  /** Present only when both the chunk and the query were embedded with the same model. */
  embedding?: Float32Array | null;
}

/** Okapi BM25 over the candidate set. Returns one score per candidate, in input order. */
export function bm25Scores(query: string, docs: ReadonlyArray<{ text: string }>, k1 = 1.2, b = 0.75): number[] {
  const qTerms = Array.from(new Set(tokenize(query)));
  if (qTerms.length === 0 || docs.length === 0) return docs.map(() => 0);
  const docTokens = docs.map((d) => tokenize(d.text));
  const avgdl = docTokens.reduce((s, t) => s + t.length, 0) / docTokens.length || 1;
  const n = docs.length;
  const df = new Map<string, number>();
  for (const term of qTerms) df.set(term, docTokens.filter((tokens) => tokens.includes(term)).length);
  return docTokens.map((tokens) => {
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    let score = 0;
    for (const term of qTerms) {
      const f = tf.get(term) ?? 0;
      if (f === 0) continue;
      const d = df.get(term) ?? 0;
      const idf = Math.log(1 + (n - d + 0.5) / (d + 0.5));
      score += (idf * (f * (k1 + 1))) / (f + k1 * (1 - b + (b * tokens.length) / avgdl));
    }
    return score;
  });
}

export function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

/**
 * Lexical always; semantic blended in only when a query vector exists. BM25 is normalised by its
 * best score so the two halves are on the same 0..1 scale. Zero-scoring candidates are dropped.
 */
export function rankCandidates<T extends RankCandidate>(query: string, candidates: ReadonlyArray<T>, queryEmbedding: Float32Array | null, limit: number): Array<T & { score: number }> {
  const lexical = bm25Scores(query, candidates);
  const best = Math.max(0, ...lexical);
  const scored = candidates.map((c, i) => {
    const lex = best > 0 ? lexical[i] / best : 0;
    const sem = queryEmbedding && c.embedding ? Math.max(0, cosine(queryEmbedding, c.embedding)) : null;
    const score = sem === null ? lex : 0.5 * lex + 0.5 * sem;
    return { ...c, score };
  });
  return scored
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** Float32 little-endian, the storage format of AiDocChunk.embedding. */
export function encodeEmbedding(vector: ReadonlyArray<number>): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(vector.length * 4));
  const view = new DataView(out.buffer);
  vector.forEach((v, i) => view.setFloat32(i * 4, v, true));
  return out;
}

export function decodeEmbedding(bytes: Uint8Array | null | undefined): Float32Array | null {
  if (!bytes || bytes.byteLength === 0 || bytes.byteLength % 4 !== 0) return null;
  const buf = Buffer.from(bytes);
  const out = new Float32Array(buf.byteLength / 4);
  for (let i = 0; i < out.length; i++) out[i] = buf.readFloatLE(i * 4);
  return out;
}
