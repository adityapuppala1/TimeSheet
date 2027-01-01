/**
 * WHAT: "Create" in the phone design. The plus turns into a cross, and what can be started flies out of it along a curve, each symbol
 * turning into its place. It goes back the same way. Who asked the phone for less movement gets the same menu, simply there.
 * The places are worked out from where the button stands: above it or below it, with the words on the side that has room.
 */
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Plus } from "lucide-react";
import { useRef, useState, type CSSProperties } from "react";
import { Link } from "react-router";
import { areaOf } from "../../lib/phone-area";
import { buzz } from "../../lib/phone-motion";
import type { CreateItem } from "../../lib/phone-nav";
import { Button } from "../ui/button";
import "./create-menu.css";

export interface Fan {
  /** The middle of the button. */
  x: number;
  y: number;
  up: boolean;
  /** The words stand to the left of the symbols. */
  left: boolean;
  /** From one symbol to the next. */
  step: number;
}

const STEP = 64;
/** A finger needs this much. Should that not fit, the list scrolls. */
const LEAST = 50;

export function fanOf(box: { left: number; top: number; width: number; height: number }, count: number, width: number, height: number): Fan {
  const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
  const up = y > height / 2;
  const room = (up ? y : height - y) - 48;
  return { x, y, up, left: x > width / 2, step: Math.max(LEAST, Math.min(STEP, Math.floor(room / count))) };
}

/** How far a symbol stands out of the line, so that together they lie on a curve. */
export const bend = (index: number, count: number): number => (count < 2 ? 0 : Math.round(Math.sin((Math.PI * index) / (count - 1)) * 22));

const px = (value: number) => `${Math.round(value)}px`;

export function CreateMenu({ items, className, plain = false }: Readonly<{ items: CreateItem[]; className?: string; plain?: boolean }>) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [fan, setFan] = useState<Fan | null>(null);
  if (items.length === 0) return null;

  const change = (next: boolean) => {
    if (next && button.current) {
      setFan(fanOf(button.current.getBoundingClientRect(), items.length, window.innerWidth, window.innerHeight));
      buzz("done");
    }
    setOpen(next);
  };
  const place = fan && ({ "--x": px(fan.x), "--y": px(fan.y), "--step": px(fan.step), "--way": fan.up ? -1 : 1, "--side": fan.left ? -1 : 1, "--count": items.length } as CSSProperties);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={change}>
      <DialogPrimitive.Trigger asChild>
        <Button ref={button} variant={plain ? "ghost" : "default"} size="icon" className={className} aria-label="Create">
          <Plus className="size-6!" />
        </Button>
      </DialogPrimitive.Trigger>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fan-shade" />
        {/* A tap beside the symbols lands on this layer, and closes it. */}
        <DialogPrimitive.Content className="fan" style={place ?? undefined} data-up={fan?.up ? "" : undefined} data-left={fan?.left ? "" : undefined} aria-describedby={undefined} onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
          <DialogPrimitive.Title className="sr-only">Create</DialogPrimitive.Title>
          <ul className="fan-list" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
            {items.map((item, index) => (
              <li key={item.label} style={{ "--i": index, "--bend": px(bend(index, items.length)) } as CSSProperties}>
                <Link to={item.to} onClick={() => setOpen(false)} data-area={areaOf(item.to)} className="fan-item focus-ring">
                  <span className="fan-icon"><item.icon aria-hidden="true" /></span>
                  <span className="fan-word">{item.label}</span>
                </Link>
              </li>
            ))}
          </ul>
          <DialogPrimitive.Close className="fan-close focus-ring" aria-label="Close"><Plus aria-hidden="true" /></DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
