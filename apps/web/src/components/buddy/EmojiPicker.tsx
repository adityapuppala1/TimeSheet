/** WHAT: the emoji to choose from: the same list the server accepts as reactions. It comes with the chat page, so that it opens without a connection too. */
import { BUDDY_REACTIONS } from "@timesheet/shared";

export function EmojiPicker({ onPick }: Readonly<{ onPick: (emoji: string) => void }>) {
  return (
    <div className="max-h-64 overflow-y-auto overscroll-contain" role="group" aria-label="Emoji">
      {BUDDY_REACTIONS.map((group) => (
        <div key={group.title}>
          <p className="px-1 pb-1 pt-2 text-xs font-semibold text-muted-foreground">{group.title}</p>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(44px,1fr))]">
            {group.emoji.map((emoji) => (
              <button key={emoji} type="button" className="focus-ring grid h-[44px] place-items-center rounded-lg text-2xl leading-none hover:bg-muted" aria-label={emoji} onClick={() => onPick(emoji)}>
                {emoji}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
