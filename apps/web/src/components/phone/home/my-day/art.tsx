/** The drawings of the person's day, from the approved mock-ups. Nothing here is read out: the words beside them say it. */
import type { CSSProperties } from "react";
import { detailOf, paletteOf } from "../../../../lib/my-day";

interface Look {
  variation: number;
  years?: number;
}

const star = (x: number, y: number, r: number) =>
  `M${Array.from({ length: 10 }, (_, i) => {
    const a = (i * Math.PI) / 5 - Math.PI / 2;
    const q = i % 2 ? r * 0.45 : r;
    return `${(x + Math.cos(a) * q).toFixed(1)} ${(y + Math.sin(a) * q).toFixed(1)}`;
  }).join("L")}Z`;

export function Bunting({ variation }: Readonly<Look>) {
  const { party } = paletteOf(variation);
  return (
    <svg className="md-bunting" viewBox="0 0 322 52" aria-hidden="true">
      <path d="M-4 2Q161 46 326 2" fill="none" stroke="currentColor" strokeWidth="1.5" />
      {[8, 42, 76, 110, 144, 178, 212, 246, 280].map((x, i) => {
        const t = (x + 10) / 322;
        return <path key={x} fill={party[i % 5]} d={`M${x} ${4 + 86 * t * (1 - t)}h20l-10 21z`} />;
      })}
    </svg>
  );
}

const CANDLES = [
  [126, 161, 196],
  [117, 146, 176, 205]
];

function Candle({ x, colour }: Readonly<{ x: number; colour: string }>) {
  return (
    <g>
      <path d={`M${x - 4.5} 62h9v32h-9z`} fill={colour} />
      <path d={`M${x - 4.5} 72l9-6v7l-9 6zM${x - 4.5} 86l9-6v7l-9 6z`} fill="#fff" opacity="0.7" />
      <path d={`M${x} 62v-5`} stroke="#14203a" strokeWidth="1.6" />
    </g>
  );
}

const Topping = ({ x, detail }: Readonly<{ x: number; detail: 0 | 1 }>) =>
  detail === 0 ? (
    <g>
      <circle cx={x} cy="137" r="8" fill="#d92b4b" />
      <circle cx={x - 2.5} cy="134" r="2" fill="#fff" opacity="0.8" />
    </g>
  ) : (
    <path d={star(x, 136, 11)} fill="#ffd84d" stroke="#d99a06" strokeWidth="1.5" />
  );

/** A birthday's cake: `out` once the candles are blown out. */
export function Cake({ variation, out }: Readonly<Look & { out: boolean }>) {
  const p = paletteOf(variation);
  const detail = detailOf(variation);
  const xs = CANDLES[detail];
  return (
    <svg className="md-art" viewBox="0 20 322 200" data-out={out || undefined} aria-hidden="true">
      <defs>
        <radialGradient id="md-glow">
          <stop offset="0" stopColor="#fff3b0" />
          <stop offset="1" stopColor="#fff3b0" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g className="md-drop">
        <ellipse cx="161" cy="206" rx="98" ry="10" fill="#000" opacity="0.16" />
        <path d="M76 196h170l-12 12H88z" fill="#fff" />
        <rect x="87" y="140" width="148" height="58" rx="9" fill={p.sponge} />
        <path d="M87 149a9 9 0 0 1 9-9h130a9 9 0 0 1 9 9v10c0 13-16 13-16 0 0 20-17 20-17 2 0 12-17 12-17 0 0 24-18 24-18 2 0 11-16 11-16 0 0 18-17 18-17 0 0 12-16 12-16 0 0 17-15 15-15-2z" fill="#fff1e3" />
        <path d="M87 178h148v7H87z" fill={p.stripe} />
        <rect x="110" y="96" width="102" height="46" rx="8" fill={p.tier} />
        <path d="M110 104a8 8 0 0 1 8-8h86a8 8 0 0 1 8 8v6c0 11-13 11-13 0 0 16-14 16-14 1 0 10-15 10-15 0 0 17-16 17-16 0 0 10-15 10-15 0 0 14-14 14-14 0 0 9-15 7-15-3z" fill="#fff" />
        {[120, 140, 161, 182, 202].map((x, i) =>
          detail === 0 ? <circle key={x} cx={x} cy="131" r="3.6" fill={p.party[(i + 1) % 5]} /> : <rect key={x} x={x - 2} y="126" width="4" height="10" rx="2" fill={p.party[i % 5]} transform={`rotate(${i * 37 - 60} ${x} 131)`} />
        )}
        <Topping x={100} detail={detail} />
        <Topping x={222} detail={detail} />
        {xs.map((x, i) => (
          <Candle key={x} x={x} colour={p.party[(3 - i + 5) % 5]} />
        ))}
        <circle className="md-glow" cx="161" cy="52" r="56" fill="url(#md-glow)" />
        {xs.map((x) => (
          <g key={x}>
            <path className="md-flame" d={`M${x} 58c-8-6-5-13 0-22 5 9 8 16 0 22z`} fill="#ffb020" />
            <path className="md-flame" d={`M${x} 57c-4-3-2-7 0-11 2 4 4 8 0 11z`} fill="#fff6c8" />
            <path className="md-smoke" d={`M${x} 54c-6-8 6-12 0-22`} fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
          </g>
        ))}
      </g>
    </svg>
  );
}

const MOST_STARS = 7;

/** An anniversary's medal, with a star for each year (seven at most). `lit` once they are lit. */
export function Medal({ variation, years = 1, lit }: Readonly<Look & { lit: boolean }>) {
  const p = paletteOf(variation);
  const count = Math.min(MOST_STARS, Math.max(1, years));
  const at = Array.from({ length: count }, (_, i) => {
    const a = Math.PI * (count === 1 ? 0.5 : 1.08 - (1.16 * i) / (count - 1));
    return [161 + Math.cos(a) * 108, 122 - Math.sin(a) * (count === 1 ? 118 : 96)] as const;
  });
  return (
    <svg className="md-art" viewBox="0 0 322 200" data-lit={lit || undefined} aria-hidden="true">
      <g className="md-drop">
        <path d="M128 20l22 66h22l22-66h-22l-11 34-11-34z" fill={p.ribbon} />
        <path d="M128 20h15l24 66h-17z" fill={p.ribbonDark} />
        <circle cx="161" cy="128" r="55" fill="#d99a06" />
        <circle cx="161" cy="124" r="55" fill="#ffd24a" />
        <circle cx="161" cy="124" r="44" fill="#f7b91c" />
        {detailOf(variation) === 1 && <circle cx="161" cy="124" r="49.5" fill="none" stroke="#fff6cf" strokeWidth="3" strokeDasharray="1 9" strokeLinecap="round" />}
        <path d="M123 102a44 44 0 0 1 50-21" stroke="#fff6cf" strokeWidth="6" strokeLinecap="round" fill="none" />
        <text x="161" y="141" textAnchor="middle" className="md-figure" fontSize="54" fill="#14203a">
          {years}
        </text>
        <text x="161" y="160" textAnchor="middle" className="md-figure" fontSize="14" fill="#14203a">
          {years === 1 ? "year" : "years"}
        </text>
      </g>
      {at.map(([x, y], i) => (
        <path key={`${x}-${y}`} className="md-star" style={{ "--i": i } as CSSProperties} d={star(x, y, 14)} />
      ))}
    </svg>
  );
}

/** The small picture on the card: a slice of cake, or the medal. */
export function Bloom({ kind, variation, years = 1 }: Readonly<Look & { kind: "BIRTHDAY" | "ANNIVERSARY" }>) {
  const p = paletteOf(variation);
  return (
    <svg className="md-bloom" viewBox="0 0 96 84" aria-hidden="true">
      {kind === "BIRTHDAY" ? (
        <g>
          <path d="M14 74h68v6H14z" fill="#d9dfea" />
          <rect x="20" y="44" width="56" height="30" rx="5" fill={p.sponge} />
          <path d="M20 49a5 5 0 0 1 5-5h46a5 5 0 0 1 5 5v5c0 7-9 7-9 0 0 11-10 11-10 0 0 7-9 7-9 0 0 11-10 11-10 0 0 7-9 7-9 0 0 7-9 7-9 0z" fill={p.tier} />
          <path d="M45 24h6v20h-6z" fill={p.party[3]} />
          <path d="M48 22c-6-5-3-10 0-16 3 6 6 11 0 16z" fill="#ffb020" />
        </g>
      ) : (
        <g>
          <path d="M30 2l12 30h12L66 2H54l-6 16-6-16z" fill={p.ribbon} />
          <circle cx="48" cy="54" r="28" fill="#ffd24a" />
          <circle cx="48" cy="54" r="21" fill="#f7b91c" />
          <text x="48" y="65" textAnchor="middle" className="md-figure" fontSize="30" fill="#14203a">
            {years}
          </text>
        </g>
      )}
    </svg>
  );
}

/** A balloon for a birthday, a paper lantern for an anniversary. The face is laid over its middle by the caller. */
export function Balloon({ kind, colour, detail }: Readonly<{ kind: "BIRTHDAY" | "ANNIVERSARY"; colour: string; detail: 0 | 1 }>) {
  return (
    <svg viewBox="0 0 70 112" aria-hidden="true">
      <path d="M35 78q-9 16 0 34" stroke="currentColor" strokeWidth="1.5" fill="none" />
      {kind === "BIRTHDAY" ? (
        <g>
          <path d="M35 2c19 0 30 14 30 32S47 76 35 76 5 52 5 34 16 2 35 2z" fill={colour} />
          <path d="M30 82l5-7 5 7z" fill={colour} />
          <path d="M15 26c2-8 7-12 13-13" stroke="#fff" strokeWidth="5" strokeLinecap="round" fill="none" opacity="0.65" />
          {detail === 1 && [18, 35, 52].map((x) => <circle key={x} cx={x} cy={x === 35 ? 12 : 58} r="3" fill="#fff" opacity="0.7" />)}
        </g>
      ) : (
        <g>
          <path d="M14 8h42l9 48-14 20H19L5 56z" fill={detail === 0 ? "#ffb64a" : "#ff9466"} />
          <path d="M14 8h42l3 12H11z" fill={colour} />
          <path d="M19 76h32l3-5H16z" fill={colour} />
          <circle cx="35" cy="44" r="25" fill="#fff0a8" opacity="0.65" />
        </g>
      )}
    </svg>
  );
}

/** The globe of the fireworks design: its moon goes round twice and stays. */
export function Globe() {
  return (
    <svg className="md-globe" viewBox="0 0 120 120" aria-hidden="true">
      <circle cx="60" cy="60" r="34" fill="#3b82d6" />
      <path d="M38 46c10-12 22-8 20 0s-14 6-12 14-8 2-8-14zM66 62c10-4 22 2 16 14s-16 8-14 0-8-10-2-14z" fill="#8fe0c0" />
      <path d="M36 50a26 26 0 0 1 16-14" stroke="#fff" strokeWidth="4" strokeLinecap="round" fill="none" opacity="0.7" />
      <ellipse cx="60" cy="60" rx="54" ry="18" fill="none" stroke="currentColor" strokeWidth="2" opacity="0.6" transform="rotate(-18 60 60)" />
      <g className="md-orbit">
        <circle cx="60" cy="7" r="6" fill="#ffd84d" />
      </g>
    </svg>
  );
}

export function Skyline() {
  return (
    <svg className="md-skyline" viewBox="0 0 322 150" preserveAspectRatio="none" aria-hidden="true">
      <path fill="#0a1230" d="M0 90h28V58h34v40h20V36h30v54h26V70h32v28h18V22h28v72h30V62h34v34h42v54H0z" />
      {[[38, 70], [48, 84], [90, 50], [100, 66], [90, 82], [150, 82], [196, 38], [206, 56], [196, 74], [258, 76], [268, 90]].map(([x, y]) => (
        <path key={`${x}-${y}`} fill="#ffd27a" d={`M${x} ${y}h5v6h-5z`} />
      ))}
    </svg>
  );
}
