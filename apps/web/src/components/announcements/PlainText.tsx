/** Text as HR wrote it: its line breaks, and web addresses that can be opened. With `rich`, mentions and hashtags too. Never HTML. */
import { RichPieces, type Rich } from "../rich/RichText";

export function PlainText({ text, rich, className = "" }: Readonly<{ text: string; rich?: Rich; className?: string }>) {
  return (
    <div className={`whitespace-pre-line break-words text-sm leading-6 ${className}`}>
      <RichPieces text={text} rich={rich} />
    </div>
  );
}
