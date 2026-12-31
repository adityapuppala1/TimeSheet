/** Celebrations in the phone design: today first, then what is coming. A person opens in a sheet with the note and the wishes. */
import { GoodNews } from "../objects/GoodNews";
import { PhoneItem, PhoneList, PhoneSection, Pill } from "../kit";
import { Button } from "../../ui/button";
import type { CelebrationPageItem } from "../../attendance/Celebrations";
import { fileUrl } from "../../../services/api";
import { inDaysLabel, occasionBadge, weekdayLabel } from "../../../lib/celebrations";
import { profileInitials } from "../../ProfileCard";
import "./self.css";

const nameOf = (i: CelebrationPageItem) => (i.isMe ? "You" : i.name);
const keyOf = (i: CelebrationPageItem) => `${i.userId}-${i.kind}-${i.date}`;

function Face({ item }: Readonly<{ item: CelebrationPageItem }>) {
  const src = fileUrl(item.avatarUrl);
  return <span className="self-face" aria-hidden="true">{src ? <img src={src} alt="" /> : profileInitials(item.name)}</span>;
}

function actionWords(item: CelebrationPageItem): string {
  if (item.isMe) return "Your wishes";
  return item.canWish ? "Send a wish" : "Read the wishes";
}

function Today({ item, onOpen }: Readonly<{ item: CelebrationPageItem; onOpen: (i: CelebrationPageItem) => void }>) {
  return (
    <article className="phone-card self-main" aria-label={`${nameOf(item)}, ${occasionBadge(item)}`}>
      <div className="flex items-center gap-3">
        <Face item={item} />
        <div className="min-w-0 flex-1">
          <h3>{nameOf(item)}</h3>
          <p className="text-sm text-muted-foreground">{[occasionBadge(item), item.designation, item.department].filter(Boolean).join(" · ")}</p>
        </div>
      </div>
      {item.wishCount > 0 && <p><Pill tone="info">{item.wishCount === 1 ? "1 wish" : `${item.wishCount} wishes`}</Pill></p>}
      <Button className="self-wide" aria-haspopup="dialog" onClick={() => onOpen(item)}>{actionWords(item)}</Button>
    </article>
  );
}

function Upcoming({ title, items, today, onOpen }: Readonly<{ title: string; items: CelebrationPageItem[]; today: string; onOpen: (i: CelebrationPageItem) => void }>) {
  if (items.length === 0) return null;
  return (
    <PhoneSection title={title} className="!mt-0">
      <PhoneList label={title}>
        {items.map((i) => (
          <PhoneItem key={keyOf(i)} mark={<Face item={i} />} title={nameOf(i)} text={`${occasionBadge(i)} · ${weekdayLabel(i.date)} · ${inDaysLabel(i.date, today)}`} onClick={() => onOpen(i)} />
        ))}
      </PhoneList>
    </PhoneSection>
  );
}

export function PhoneCelebrations({ items, today, onOpen }: Readonly<{ items: CelebrationPageItem[]; today: string; onOpen: (i: CelebrationPageItem) => void }>) {
  const todays = items.filter((i) => i.section === "TODAY");
  return (
    <div className="grid min-w-0 gap-4">
      <GoodNews kind="anniversary" items={todays.filter((i) => i.isMe && i.kind === "ANNIVERSARY").map((i) => ({ id: i.date, done: true }))} />
      <PhoneSection title="Today" className="!mt-0">
        {todays.length === 0 ? <p className="phone-card text-sm text-muted-foreground">Nobody today.</p> : <div className="grid gap-2">{todays.map((i) => <Today key={keyOf(i)} item={i} onOpen={onOpen} />)}</div>}
      </PhoneSection>
      <Upcoming title="This week" items={items.filter((i) => i.section === "THIS_WEEK")} today={today} onOpen={onOpen} />
      <Upcoming title="Coming up" items={items.filter((i) => i.section === "COMING_UP")} today={today} onOpen={onOpen} />
    </div>
  );
}
