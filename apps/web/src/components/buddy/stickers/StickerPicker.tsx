/** WHAT: the stickers to choose from, each with its name. One Tab stop: the arrow keys, Home and End move between them, Enter or Space sends. */
import { useRef, useState, type KeyboardEvent } from "react";
import { BUDDY_STICKERS, type BuddyStickerId } from "@timesheet/shared";
import { StickerPicture } from "./pictures";

const COLUMNS = 3;
const LAST = BUDDY_STICKERS.length - 1;
const STEP: Record<string, (at: number) => number> = {
  ArrowRight: (at) => at + 1,
  ArrowLeft: (at) => at - 1,
  ArrowDown: (at) => at + COLUMNS,
  ArrowUp: (at) => at - COLUMNS,
  Home: () => 0,
  End: () => LAST
};

export function StickerPicker({ onPick }: Readonly<{ onPick: (id: BuddyStickerId) => void }>) {
  const [at, setAt] = useState(0);
  const grid = useRef<HTMLDivElement>(null);
  const move = (event: KeyboardEvent) => {
    const next = STEP[event.key]?.(at);
    if (next === undefined) return;
    event.preventDefault();
    if (next < 0 || next > LAST) return;
    setAt(next);
    grid.current?.querySelectorAll("button")[next].focus();
  };
  return (
    <div ref={grid} role="group" aria-label="Stickers" onKeyDown={move} className="grid max-h-72 scroll-py-1 grid-cols-3 gap-1 overflow-y-auto overscroll-contain p-1">
      {BUDDY_STICKERS.map(({ id, name }, i) => (
        <button key={id} type="button" tabIndex={i === at ? 0 : -1} onFocus={() => setAt(i)} onClick={() => onPick(id)} className="focus-ring grid min-h-[92px] justify-items-center gap-1 rounded-lg p-1.5 hover:bg-muted">
          <StickerPicture id={id} className="h-14 w-14" />
          <span className="text-center text-xs font-medium leading-tight">{name}</span>
        </button>
      ))}
    </div>
  );
}
