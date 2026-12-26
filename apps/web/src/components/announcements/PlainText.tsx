/** Text as HR wrote it: its line breaks, and web addresses that can be opened. Never HTML. */
const ADDRESS = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/gi;

export function PlainText({ text, className = "" }: Readonly<{ text: string; className?: string }>) {
  return (
    <div className={`whitespace-pre-line break-words text-sm leading-6 ${className}`}>
      {text.split(ADDRESS).map((part, i) =>
        /^https?:\/\//i.test(part) ? (
          <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="focus-ring rounded break-all font-medium text-primary underline underline-offset-2">{part}</a>
        ) : (
          part
        )
      )}
    </div>
  );
}
