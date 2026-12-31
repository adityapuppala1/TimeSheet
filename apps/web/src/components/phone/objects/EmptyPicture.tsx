/** The picture of an empty page: drawn from the app's own day bar and amber marker, or one of the 3D objects. Decoration only. */
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import "./objects.css";
import { PhoneObject } from "./PhoneObject";
import { pictureFor, type Picture } from "./picture-for";

/** The amber marker of the day bar. */
const marker = (x: number, y: number, h: number) => (
  <>
    <path className="n" d={`M${x - 1.5} ${y}h3v${h}h-3z`} />
    <circle className="n" cx={x} cy={y} r="6" />
  </>
);

const DRAWINGS: Partial<Record<Picture, ReactNode>> = {
  calendar: (
    <>
      <path className="s" d="M34 26h108v84H34z" />
      <path className="p" d="M34 26h108v20H34z" />
      <path className="l" d="M58 16v18M118 16v18" />
      {[0, 1, 2, 3, 4].map((i) => <path key={i} className="m" d={`M${44 + i * 19} 58h12v12h-12zM${44 + i * 19} 80h12v12h-12z`} />)}
      {marker(107, 56, 48)}
    </>
  ),
  done: (
    <>
      <rect className="s" x="14" y="50" width="148" height="30" rx="9" />
      <rect className="p" x="16" y="52" width="112" height="26" rx="7" />
      <path className="t" d="m58 65 9 9 18-19" />
      {marker(128, 38, 52)}
    </>
  ),
  stack: (
    <>
      <path className="m" d="M52 18h84v52H52z" />
      <path className="s" d="M42 32h88v52H42z" />
      <path className="s" d="M30 48h92v56H30z" />
      <path className="p" d="M42 62h34v8H42z" />
      <path className="m" d="M42 78h62v7H42z" />
      {marker(122, 36, 56)}
    </>
  ),
  search: (
    <>
      <path className="m" d="M18 34h108v14H18zM18 58h108v14H18zM18 82h108v14H18z" />
      <circle className="s" cx="104" cy="62" r="29" />
      <path className="l" d="m125 84 24 24" />
      <path className="n" d="M88 60h32v5H88z" />
    </>
  ),
  messages: (
    <>
      <path className="s" d="M22 24h86v46H52L36 84V70H22z" />
      <path className="p" d="M70 58h84v40h-12v14l-16-14H70z" />
      <circle className="o" cx="96" cy="78" r="4" />
      <circle className="o" cx="112" cy="78" r="4" />
      <circle className="n" cx="128" cy="78" r="4.5" />
      <path className="m" d="M34 40h52v7H34z" />
    </>
  ),
  offline: (
    <>
      <rect className="s" x="14" y="50" width="58" height="30" rx="8" />
      <rect className="s" x="104" y="50" width="58" height="30" rx="8" />
      <rect className="p" x="16" y="52" width="40" height="26" rx="6" />
      <path className="l" d="m78 46 8 10M98 84l-8-10M88 40v8M88 82v8" />
      {marker(56, 38, 52)}
    </>
  )
};

export function EmptyPicture({ icon, title }: Readonly<{ icon: LucideIcon; title: string }>) {
  const picture = pictureFor(icon, title);
  const drawing = DRAWINGS[picture];
  if (!drawing) return <PhoneObject kind={picture as Exclude<Picture, "calendar" | "done" | "stack" | "search" | "messages" | "offline">} />;
  return (
    <svg className="pe" data-picture={picture} viewBox="0 0 176 122" aria-hidden="true">
      {drawing}
    </svg>
  );
}
