import { useMemo } from "react";
import { Renderer } from "@openuidev/react-lang";
import { AiMarkdown } from "../../ui/ai-markdown";
import { OpenUiActionProvider, type OpenUiActionEvent } from "./action-context";
import { openUiLibrary } from "./catalogue";
import { makeParser, mayContainOpenUi, toSegments } from "./parse";

let parser: ReturnType<typeof makeParser> | null = null;
const getParser = () => (parser ??= makeParser(openUiLibrary));

/**
 * The heavy half of an Ask AI answer (lazy-loaded, see OpenUiAnswer): markdown, with any valid ```openui program drawn from the catalogue. Answers
 * with no program (every answer while the workspace flag is off) take the first branch and render
 * exactly as before.
 */
export default function OpenUiRich({ content, onAction }: { content: string; onAction?: (event: OpenUiActionEvent) => void }) {
  const segments = useMemo(() => (mayContainOpenUi(content) ? toSegments(content, getParser()) : null), [content]);
  if (!segments) return <AiMarkdown content={content} />;
  return (
    <OpenUiActionProvider onAction={onAction}>
      <div className="grid gap-3">
        {segments.map((seg, i) =>
          seg.kind === "markdown" ? (
            <AiMarkdown key={i} content={seg.text} />
          ) : (
            <Renderer key={i} response={seg.program} library={openUiLibrary} isStreaming={false} />
          )
        )}
      </div>
    </OpenUiActionProvider>
  );
}
