/**
 * Optional embeddings for Ask AI retrieval. Retrieval is lexical first and must work on every
 * provider; this file only ADDS a semantic score when the workspace's enabled provider list contains
 * an OpenAI-compatible endpoint. Anthropic has no embeddings endpoint, so an Anthropic-only
 * workspace simply gets `null` here — never an error.
 *
 * Any failure (no such model on the endpoint, timeout, egress refusal) returns `null` and starts a
 * short cool-down, so a provider without embeddings costs one failed call per ten minutes rather
 * than one per question.
 */
import OpenAI from "openai";
import { requireTenantContext } from "../config/tenant-context.js";
import { assertPublicEgressTarget } from "../utils/egress.js";
import { getEnabledProviderConfigs, resolveApiKey } from "./ai.service.js";

/** The OpenAI embeddings model asked for. A provider that does not serve it falls back to lexical. */
export const EMBEDDING_MODEL = "text-embedding-3-small";
const COOLDOWN_MS = 10 * 60_000;
const TIMEOUT_MS = 15_000;
const failedAt = new Map<string, number>();

function orgKey(): string {
  try {
    return requireTenantContext().orgId;
  } catch {
    return "none";
  }
}

export async function embeddingEndpoint(): Promise<{ baseUrl: string; apiKey: string } | null> {
  const last = failedAt.get(orgKey());
  if (last && Date.now() - last < COOLDOWN_MS) return null;
  const configs = await getEnabledProviderConfigs();
  const row = configs.find((c) => c.provider === "OPENAI_COMPATIBLE" && c.baseUrl);
  if (!row?.baseUrl) return null;
  return { baseUrl: row.baseUrl, apiKey: resolveApiKey(row) };
}

/** One vector per input, or null when embeddings are unavailable for this workspace right now. */
export async function embedTexts(texts: string[]): Promise<{ model: string; vectors: number[][] } | null> {
  if (texts.length === 0) return { model: EMBEDDING_MODEL, vectors: [] };
  try {
    const endpoint = await embeddingEndpoint();
    if (!endpoint) return null;
    await assertPublicEgressTarget(endpoint.baseUrl, "The AI provider base URL");
    const client = new OpenAI({ apiKey: endpoint.apiKey || "not-needed", baseURL: endpoint.baseUrl, timeout: TIMEOUT_MS, maxRetries: 0 });
    const res = await client.embeddings.create({ model: EMBEDDING_MODEL, input: texts });
    const vectors = res.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
    if (vectors.length !== texts.length) return null;
    return { model: EMBEDDING_MODEL, vectors };
  } catch (error) {
    failedAt.set(orgKey(), Date.now());
    console.warn("[ai-doc] embeddings unavailable, using lexical retrieval:", (error as Error).message.slice(0, 200));
    return null;
  }
}
