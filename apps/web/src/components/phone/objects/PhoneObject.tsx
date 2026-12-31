/**
 * The eight objects of the phone design: one outline stacked in depth, then its face, drawn in SVG and turned with CSS. They lean towards
 * the finger and turn once on a tap. They carry no information, so screen readers do not hear of them. Their colours are their own.
 */
import type { MouseEvent, PointerEvent, ReactNode } from "react";
import { calm } from "../../../lib/phone-motion";
import "./objects.css";

export type ObjectKind = "cal" | "clock" | "coin" | "tick" | "shield" | "chat" | "cup" | "bag";

const TICKET = "M14 34h76v13a8 8 0 0 0 0 16v13H14V63a8 8 0 0 0 0-16z";
const SHIELD = "M52 15 84 27v26c0 20-15 32-32 39-17-7-32-19-32-39V27z";
const BUBBLE = "M28 20h48a14 14 0 0 1 14 14v24a14 14 0 0 1-14 14H50L32 88V72h-4a14 14 0 0 1-14-14V34a14 14 0 0 1 14-14z";

interface Drawing {
  /** The colour of the depth behind the face. */
  side: string;
  body: ReactNode;
  face: ReactNode;
}

const OBJECTS: Readonly<Record<ObjectKind, Drawing>> = {
  cal: {
    side: "#b4503a",
    body: <rect x="16" y="20" width="72" height="68" rx="13" />,
    face: (
      <>
        <rect x="16" y="20" width="72" height="68" rx="13" fill="#fff6ec" />
        <path d="M16 41V33a13 13 0 0 1 13-13h46a13 13 0 0 1 13 13v8z" fill="#ee7a5f" />
        <path d="M33 13v14M71 13v14" stroke="#7d3324" strokeWidth="6" strokeLinecap="round" />
        <g fill="#f0c9b4">
          {[[27, 50], [46, 50], [65, 50], [27, 67]].map(([x, y]) => <rect key={`${x}-${y}`} x={x} y={y} width="12" height="11" rx="3" />)}
        </g>
        <rect x="45" y="65" width="15" height="15" rx="4" fill="#ffb224" />
      </>
    )
  },
  clock: {
    side: "#0a5a67",
    body: <circle cx="52" cy="54" r="37" />,
    face: (
      <>
        <circle cx="52" cy="54" r="37" fill="#1b8c9c" />
        <circle cx="52" cy="54" r="28" fill="#f3fbfc" />
        <path d="M52 54V34" stroke="#0d2328" strokeWidth="5" strokeLinecap="round" />
        <path d="m52 54 13 9" stroke="#ffb224" strokeWidth="5" strokeLinecap="round" />
        <circle cx="52" cy="54" r="4" fill="#0d2328" />
      </>
    )
  },
  coin: {
    side: "#c4830f",
    body: <circle cx="52" cy="54" r="36" />,
    face: (
      <>
        <circle cx="52" cy="54" r="36" fill="#ffc233" />
        <circle cx="52" cy="54" r="28" fill="none" stroke="#e09a1c" strokeWidth="3" />
        {/* A star, not a currency sign: the workspace pays in its own money. */}
        <path d="m52 36 5 12 13 1-10 8 3 13-11-7-11 7 3-13-10-8 13-1z" fill="#8a5300" />
      </>
    )
  },
  tick: {
    side: "#2a4a9e",
    body: <path d={TICKET} strokeLinejoin="round" />,
    face: (
      <>
        <path d={TICKET} fill="#4f78e0" />
        <path d="M66 38v34" stroke="#fff" strokeWidth="3" strokeDasharray="4 5" />
        <path d="m28 55 9 9 17-19" fill="none" stroke="#fff" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
      </>
    )
  },
  shield: {
    side: "#0f5e41",
    body: <path d={SHIELD} />,
    face: (
      <>
        <path d={SHIELD} fill="#23946a" />
        <path d="M52 15v77c-17-7-32-19-32-39V27z" fill="#fff" opacity=".16" />
        <path d="m38 53 10 10 19-21" fill="none" stroke="#fff" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
      </>
    )
  },
  chat: {
    side: "#573a9c",
    body: <path d={BUBBLE} />,
    face: (
      <>
        <path d={BUBBLE} fill="#8a63d8" />
        <g fill="#fff">
          <circle cx="35" cy="46" r="5" />
          <circle cx="52" cy="46" r="5" />
        </g>
        <circle cx="69" cy="46" r="5" fill="#ffc233" />
      </>
    )
  },
  cup: {
    side: "#bd7a0d",
    body: <path d="M32 16h40v10h14c0 18-6 26-19 28-3 6-6 8-9 9v12h14v13H32V75h14V63c-3-1-6-3-9-9-13-2-19-10-19-28h14z" />,
    face: (
      <>
        <path d="M32 26H18c0 18 6 26 19 28M72 26h14c0 18-6 26-19 28" fill="none" stroke="#e09a1c" strokeWidth="6" />
        <path d="M32 16h40v22c0 16-8 24-14 25v12h14v13H32V75h14V63c-6-1-14-9-14-25z" fill="#ffb224" />
        <path d="M32 16h11v44c-7-4-11-12-11-22z" fill="#fff" opacity=".35" />
        <path d="m52 27 3.5 8 8.5.8-6.4 5.6 2 8.4-7.6-4.4-7.6 4.4 2-8.4-6.4-5.6 8.5-.8z" fill="#fff" />
      </>
    )
  },
  bag: {
    side: "#9a3b2a",
    body: <rect x="12" y="34" width="80" height="54" rx="12" />,
    face: (
      <>
        <path d="M38 34V24a7 7 0 0 1 7-7h14a7 7 0 0 1 7 7v10" fill="none" stroke="#7d3324" strokeWidth="6" />
        <rect x="12" y="34" width="80" height="54" rx="12" fill="#e0674f" />
        <path d="M28 34v54M76 34v54" stroke="#ffc233" strokeWidth="6" />
        <circle cx="52" cy="59" r="10" fill="#fff6ec" />
        <path d="M42.5 59h19M52 49.5c-7 6-7 13 0 19 7-6 7-13 0-19z" fill="none" stroke="#e0674f" strokeWidth="2.4" />
      </>
    )
  }
};

const DEPTH = Array.from({ length: 9 }, (_, i) => (i - 9) * 2);

function lean(event: PointerEvent<HTMLSpanElement>) {
  if (calm()) return;
  const box = event.currentTarget.getBoundingClientRect();
  event.currentTarget.style.setProperty("--ry", `${((event.clientX - box.left) / box.width - 0.5) * 84}deg`);
  event.currentTarget.style.setProperty("--rx", `${(0.5 - (event.clientY - box.top) / box.height) * 50}deg`);
}

function rest(event: PointerEvent<HTMLSpanElement>) {
  event.currentTarget.style.removeProperty("--ry");
  event.currentTarget.style.removeProperty("--rx");
}

function turnOnce(event: MouseEvent<HTMLSpanElement>) {
  if (calm()) return;
  event.currentTarget.firstElementChild?.animate?.([{ transform: "rotateX(16deg) rotateY(-26deg)" }, { transform: "rotateX(10deg) rotateY(334deg)" }], { duration: 1000, easing: "cubic-bezier(.3,1.2,.4,1)" });
}

export function PhoneObject({ kind, size = 104 }: Readonly<{ kind: ObjectKind; size?: number }>) {
  const { side, body, face } = OBJECTS[kind];
  return (
    <span className="po" data-object={kind} aria-hidden="true" style={{ "--po-size": `${size}px` } as React.CSSProperties} onPointerMove={lean} onPointerLeave={rest} onPointerUp={rest} onPointerCancel={rest} onClick={turnOnce}>
      <span>
        {DEPTH.map((z) => (
          <svg key={z} viewBox="0 0 104 104" style={{ transform: `translateZ(${z}px)` }}>
            <g fill={side} stroke={side}>{body}</g>
          </svg>
        ))}
        <svg viewBox="0 0 104 104">{face}</svg>
      </span>
    </span>
  );
}
