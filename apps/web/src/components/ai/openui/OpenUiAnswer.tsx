import { lazy, Suspense } from "react";
import { AiMarkdown } from "../../ui/ai-markdown";
import type { OpenUiActionEvent } from "./action-context";

// The OpenUI runtime (parser, zod, renderer) is ~60 KB gzipped. Answers with no program - every
// answer while a workspace's flag is off - never download it.
const OpenUiRich = lazy(() => import("./OpenUiRich"));

/** The marker that makes an answer worth the heavy renderer. Same string as OPENUI_FENCE in shared. */
const MARKER = "```openui";

export function OpenUiAnswer({ content, onAction }: { content: string; onAction?: (event: OpenUiActionEvent) => void }) {
  if (!content.includes(MARKER)) return <AiMarkdown content={content} />;
  return (
    <Suspense fallback={<AiMarkdown content={content} />}>
      <OpenUiRich content={content} onAction={onAction} />
    </Suspense>
  );
}
