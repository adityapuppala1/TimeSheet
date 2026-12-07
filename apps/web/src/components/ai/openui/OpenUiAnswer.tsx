import { lazy, Suspense, useCallback } from "react";
import { AiMarkdown } from "../../ui/ai-markdown";
import { askAiApi } from "../../../services/api";
import type { OpenUiActionEvent } from "./action-context";
import type { RenderReport } from "./parse";

// The OpenUI runtime (parser, zod, renderer) is ~60 KB gzipped. Answers with no program - every
// answer while a workspace's flag is off - never download it.
const OpenUiRich = lazy(() => import("./OpenUiRich"));

/** The marker that makes an answer worth the heavy renderer. Same string as OPENUI_FENCE in shared. */
const MARKER = "```openui";

/** Render outcomes already sent this session: history re-renders must not repeat requests. */
const reported = new Set<string>();

type Props = {
  content: string;
  onAction?: (event: OpenUiActionEvent) => void;
  /** The Ask AI exchange this answer belongs to. Enables quality metrics (render outcome, clicks). */
  exchangeId?: string;
};

/**
 * Ask AI answer renderer shared by Ask AI, the contextual panel, the report builder and the agent
 * run trace. `enabled` is the workspace flag: off means plain markdown, byte-for-byte as before.
 */
export function OpenUiAnswer({ content, onAction, exchangeId, enabled = true }: Props & { enabled?: boolean }) {
  const onReport = useCallback(
    (report: RenderReport) => {
      if (!exchangeId || reported.has(exchangeId)) return;
      reported.add(exchangeId);
      // Metrics are best-effort: a failed report must never disturb the answer.
      askAiApi.reportOpenUi(exchangeId, report.outcome === "rendered" ? { kind: "render", outcome: "rendered" } : { kind: "render", outcome: "fallback", reason: report.reason }).catch(() => undefined);
    },
    [exchangeId]
  );
  const handleAction = useCallback(
    (event: OpenUiActionEvent) => {
      if (exchangeId) askAiApi.reportOpenUi(exchangeId, { kind: "click", action: String(event.action).slice(0, 60) }).catch(() => undefined);
      onAction?.(event);
    },
    [exchangeId, onAction]
  );
  if (!enabled || !content.includes(MARKER)) return <AiMarkdown content={content} />;
  return (
    <Suspense fallback={<AiMarkdown content={content} />}>
      <OpenUiRich content={content} onAction={handleAction} onReport={onReport} />
    </Suspense>
  );
}
