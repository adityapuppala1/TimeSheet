/** WHAT: what a festival hangs in the sun's band. Loaded only on such a day. */
import type { Festival } from "./sky";
import "./festival.css";

const LANTERNS = ["#ff7a45", "#e0457b", "#ffb224"];
const PUFFS = ["#ff4f81", "#ffc233", "#3fb8c5", "#7a55d6", "#33b27a"];

export default function Decorations({ festival }: Readonly<{ festival: Festival }>) {
  if (festival === "diwali") {
    return (
      <>
        {LANTERNS.map((colour, i) => (
          <svg key={colour} className="b-sky-lantern" viewBox="0 0 34 74" style={{ left: `${8 + i * 38}%`, animationDelay: `${i * 0.1}s` }}>
            <path d="M17 0v12" stroke="#ffe08a" />
            <path d="M8 12h18l6 14-6 22H8L2 26z" fill={colour} />
            <path d="M10 50v12M17 50v16M24 50v12" stroke="#ffd75e" strokeWidth="2.5" strokeLinecap="round" />
            <path d="M17 20q8 10 0 18-8-8 0-18z" fill="#fff3c4" />
          </svg>
        ))}
      </>
    );
  }
  if (festival === "holi") {
    return (
      <>
        {PUFFS.map((colour, i) => (
          <i key={colour} className="b-sky-puff" style={{ left: `${4 + i * 19}%`, top: i % 2 ? 2 : 22, background: colour, animationDelay: `${i * 0.18}s` }} />
        ))}
      </>
    );
  }
  return null;
}
