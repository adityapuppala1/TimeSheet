/**
 * Where the text of AI help goes, for the sentence on the screen. It has to be true, so whatever is not known to be near counts as outside.
 *
 * With a provider chosen for HR data it is that one alone (services/hr-ai-provider.ts). Otherwise every provider that is switched on can get it: when one does
 * not answer, the next is asked.
 */
import net from "node:net";
import { BUDDY_AI_RECEIVER_CHANGED, isSameReceiver, namesProvider, resolveProviderLabel, type BuddyAiPlace, type BuddyAiReceiver } from "@timesheet/shared";
import { AppError } from "../../../middleware/error.js";
import { isBlockedAddress } from "../../../utils/egress.js";
import { getEnabledProviderConfigs, getGlobalAISettings } from "../../ai.service.js";
import { hrDataProvider, isHrProviderStop } from "../../hr-ai-provider.js";

interface Provider {
  provider: "ANTHROPIC" | "OPENAI_COMPATIBLE" | "LLAMA_CPP";
  baseUrl: string | null;
  model: string;
}
/** A local Ollama hands these on to its maker's servers. */
const HANDED_ON = /(?:^|[-:])cloud$/i;
const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|::1)$/;
const OWN_NAME = /\.(?:local|internal|intranet|lan|home\.arpa)$/;

export function placeOf({ provider, baseUrl, model }: Provider): BuddyAiPlace {
  if (provider === "ANTHROPIC" || baseUrl === null || !URL.canParse(baseUrl)) return "OUTSIDE";
  // The address counts for the app's own model as well: NATIVE_AI_HOST can name another machine.
  if (provider === "OPENAI_COMPATIBLE" && HANDED_ON.test(model.trim())) return "OUTSIDE";
  const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (LOOPBACK.test(host)) return "SERVER";
  if (net.isIP(host) !== 0) return isBlockedAddress(host) ? "OWN_NETWORK" : "OUTSIDE";
  // A name without a dot is one of the own network (a container, a computer of the office).
  return OWN_NAME.test(host) || !host.includes(".") ? "OWN_NETWORK" : "OUTSIDE";
}

const named = (row: Provider) => ({ place: placeOf(row), name: resolveProviderLabel(row.provider, row.baseUrl) });
const namesOf = (some: readonly { name: string }[]) => [...new Set(some.map((one) => one.name))];

export function receiverOf(providers: readonly Provider[]): BuddyAiReceiver {
  const all = providers.map(named);
  const place = (["OUTSIDE", "OWN_NETWORK", "SERVER"] as const).find((p) => all.some((one) => one.place === p)) ?? "OUTSIDE";
  if (place !== "OUTSIDE") return { place, names: namesOf(all), near: [] };
  return { place, names: namesOf(all.filter((one) => one.place === place)), near: namesOf(all.filter((one) => one.place !== place)) };
}
/** For services/ai.service.ts, asked before each provider gets the text: did the screen name this one? */
export const mayReceive = (shown: BuddyAiReceiver) => (row: Provider): boolean => namesProvider(shown, named(row));

export async function aiReceiver(): Promise<BuddyAiReceiver> {
  const chosen = await hrDataProvider(await getGlobalAISettings()).catch((error: unknown) => {
    if (isHrProviderStop(error)) throw new AppError(503, "The AI provider chosen for HR data and chats is not available. Nothing is sent.", { code: "BUDDY_AI_PROVIDER" });
    throw error;
  });
  return receiverOf(chosen ? [chosen] : await getEnabledProviderConfigs());
}

/** The screen named another receiver than there is now. The new one goes with the refusal, so that the person can read it and press again. */
export const receiverChanged = (now: BuddyAiReceiver, message: string) => new AppError(409, message, { code: BUDDY_AI_RECEIVER_CHANGED, details: { receiver: now } });
export async function assertReceiver(shown: BuddyAiReceiver): Promise<void> {
  const now = await aiReceiver();
  if (!isSameReceiver(shown, now)) throw receiverChanged(now, "The AI service was changed, so nothing was sent. Read where the text goes now, then try again.");
}
