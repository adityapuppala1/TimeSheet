/** The colleagues' wishes on the person's own Home: the balloons (lanterns), the faces on the card and the short list. */
import type { MyDayOccasion } from "@timesheet/shared";
import { useQuery } from "@tanstack/react-query";
import { Heart, X } from "lucide-react";
import { useRef, useState, type CSSProperties } from "react";
import { Link } from "react-router";
import { detailOf, paletteOf, wishesLabel } from "../../../../lib/my-day";
import { fileUrl } from "../../../../services/api";
import { initialsFor } from "../../../AccountMenu";
import { celebrationsApi, celebrationWishesKey, type CelebrationWish } from "../../../attendance/Celebrations";
import { Avatar, AvatarFallback, AvatarImage } from "../../../ui/avatar";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../../ui/dialog";
import { Balloon } from "./art";

export const SHOWN_WISHES = 6;

export const allWishesPath = (o: MyDayOccasion, date: string) => `/app/celebrations?occasion=${o.kind.toLowerCase()}-${date}`;

export function useMyWishes(o: MyDayOccasion, userId: string, date: string): CelebrationWish[] {
  const ref = { userId, kind: o.kind, date };
  const query = useQuery({
    // The count is part of the key: a new wish is fetched when Home hears of it.
    queryKey: [...celebrationWishesKey(ref), o.wishCount],
    queryFn: () => celebrationsApi.wishes(ref),
    enabled: o.wishCount > 0,
    placeholderData: (before) => before,
    retry: false
  });
  return query.data?.wishes ?? [];
}

export function Face({ wish }: Readonly<{ wish: CelebrationWish }>) {
  const photo = fileUrl(wish.author.avatarUrl);
  return (
    <Avatar className="md-face" aria-hidden="true">
      {photo ? <AvatarImage src={photo} alt="" /> : null}
      <AvatarFallback>{initialsFor(wish.author.name)}</AvatarFallback>
    </Avatar>
  );
}

export function Faces({ wishes }: Readonly<{ wishes: CelebrationWish[] }>) {
  if (wishes.length === 0) return null;
  return (
    <span className="md-faces" aria-hidden="true">
      {wishes.slice(0, 5).map((w) => (
        <Face key={w.id} wish={w} />
      ))}
      {wishes.length > 5 && <b>+{wishes.length - 5}</b>}
    </span>
  );
}

/** Where each of one to six balloons floats: across in percent of the free room, down in pixels. */
const PLACES: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [[50, 30]],
  [[26, 40], [72, 10]],
  [[8, 44], [50, 6], [92, 40]],
  [[3, 50], [33, 8], [66, 52], [97, 12]],
  [[2, 56], [24, 6], [50, 60], [74, 0], [98, 50]],
  [[0, 50], [19, 4], [40, 70], [60, 0], [81, 62], [100, 16]]
];

interface Opened {
  id: string;
  name: string;
  text: string;
  wish?: CelebrationWish;
}

/** One balloon per wish, six at most; with none yet, one balloon carries the greeting. */
export function Balloons({ occasion, date, userId, rise }: Readonly<{ occasion: MyDayOccasion; date: string; userId: string; rise: boolean }>) {
  const wishes = useMyWishes(occasion, userId, date);
  const [open, setOpen] = useState<Opened | null>(null);
  // What was there when the balloons went up: a wish that arrives later rises by itself.
  const first = useRef<Set<string> | null>(null);
  if (!first.current && (wishes.length > 0 || occasion.wishCount === 0)) first.current = new Set(wishes.map((w) => w.id));
  const shown: Opened[] = wishes.slice(0, SHOWN_WISHES).map((w) => ({ id: w.id, name: w.author.name, text: w.body, wish: w }));
  if (occasion.wishCount === 0) shown.push({ id: "greeting", name: "Your workplace", text: occasion.note });
  const { party } = paletteOf(occasion.variation);
  const places = PLACES[Math.max(0, shown.length - 1)];
  const noun = occasion.kind === "BIRTHDAY" ? "balloon" : "lantern";
  return (
    <div className="md-balloons">
      {shown.map((b, i) => (
        <button
          key={b.id}
          type="button"
          className="md-balloon focus-ring"
          data-rise={rise || (first.current !== null && !first.current.has(b.id)) || undefined}
          data-open={open?.id === b.id || undefined}
          style={{ left: `calc((100% - 64px) * ${places[i][0] / 100})`, top: places[i][1], "--i": i } as CSSProperties}
          aria-expanded={open?.id === b.id}
          aria-label={`Open the ${noun} from ${b.name}`}
          onClick={() => setOpen(b)}
        >
          <span>
            <Balloon kind={occasion.kind} colour={party[i % 5]} detail={detailOf(occasion.variation)} />
            <i className="md-balloon-face">{b.wish ? <Face wish={b.wish} /> : <Heart aria-hidden="true" />}</i>
          </span>
        </button>
      ))}
      {open && (
        <div className="md-wish" role="status">
          {open.wish ? <Face wish={open.wish} /> : <Heart aria-hidden="true" className="md-wish-heart" />}
          <p>
            <b>{open.name}</b>
            <span>{open.text}</span>
          </p>
          <button type="button" className="focus-ring" aria-label="Close the wish" onClick={() => setOpen(null)}>
            <X aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}

/** "5 wishes" under the other designs: the first six, and the way to the rest. */
export function WishesButton({ occasion, date, userId }: Readonly<{ occasion: MyDayOccasion; date: string; userId: string }>) {
  const wishes = useMyWishes(occasion, userId, date);
  const [open, setOpen] = useState(false);
  if (occasion.wishCount === 0) return null;
  return (
    <>
      <button type="button" className="md-chip focus-ring" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Faces wishes={wishes.slice(0, 3)} />
        {wishesLabel(occasion.wishCount)}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[440px]">
          <DialogHeader>
            <DialogTitle>Wishes for you</DialogTitle>
            <DialogDescription>{wishesLabel(occasion.wishCount)} from your colleagues.</DialogDescription>
          </DialogHeader>
          <ul className="md-list">
            {wishes.slice(0, SHOWN_WISHES).map((w) => (
              <li key={w.id}>
                <Face wish={w} />
                <p>
                  <b>{w.author.name}</b>
                  <span>{w.body}</span>
                </p>
              </li>
            ))}
          </ul>
          <Link to={allWishesPath(occasion, date)} className="md-all focus-ring">
            See all on Celebrations
          </Link>
        </DialogContent>
      </Dialog>
    </>
  );
}
