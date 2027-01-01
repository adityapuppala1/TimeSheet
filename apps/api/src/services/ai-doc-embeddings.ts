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
import { DEFAULT_DOCUMENT_SEARCH_EMBEDDING_MODEL, isDocumentSearchEmbeddingModel, type DocumentSearchEmbeddingModel } from "@timesheet/shared";
import OpenAI from "openai";
import { requireTenantContext } from "../config/tenant-context.js";
import { assertPublicEgressTarget, egressFetch } from "../utils/egress.js";
import { getEnabledProviderConfigs, getGlobalAISettings, resolveApiKey } from "./ai.service.js";

/** The default embeddings model. A provider that does not serve the chosen model falls back to lexical. */
export const EMBEDDING_MODEL = DEFAULT_DOCUMENT_SEARCH_EMBEDDING_MODEL;

/**
 * The workspace's chosen model (Settings → AI). Anything not on the allow-list (a hand-edited row,
 * a model since removed) falls back to the default rather than being sent to the provider.
 */
export async function currentEmbeddingModel(): Promise<DocumentSearchEmbeddingModel> {
  try {
    const stored = (await getGlobalAISettings())?.documentSearchEmbeddingModel;
    return isDocumentSearchEmbeddingModel(stored) ? stored : EMBEDDING_MODEL;
  } catch {
    return EMBEDDING_MODEL;
  }
}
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

/**
 * One vector per input, or null when embeddings are unavailable for this workspace right now. `hrData`: the text may hold HR data, so
 * with a provider chosen for that (hr-ai-provider.ts) nothing is sent: the stored vectors are the usual provider's, and matching
 * words needs none.
 */
export async function embedTexts(texts: string[], modelOverride?: DocumentSearchEmbeddingModel, hrData = false): Promise<{ model: string; vectors: number[][] } | null> {
  if (hrData && (await getGlobalAISettings()).hrDataProviderId) return null;
  const model = modelOverride ?? (await currentEmbeddingModel());
  if (texts.length === 0) return { model, vectors: [] };
  try {
    const endpoint = await embeddingEndpoint();
    if (!endpoint) return null;
    await assertPublicEgressTarget(endpoint.baseUrl, "The AI provider base URL");
    const client = new OpenAI({ apiKey: endpoint.apiKey || "not-needed", baseURL: endpoint.baseUrl, timeout: TIMEOUT_MS, maxRetries: 0, fetch: egressFetch });
    const res = await client.embeddings.create({ model, input: texts });
    const vectors = res.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
    if (vectors.length !== texts.length) return null;
    return { model, vectors };
  } catch (error) {
    failedAt.set(orgKey(), Date.now());
    console.warn("[ai-doc] embeddings unavailable, using lexical retrieval:", (error as Error).message.slice(0, 200));
    return null;
  }
}
