/** The harvest and the kitchen: the Pongal pot, sugarcane, wheat, the butter pot, modak, mango leaves. */
import { at, Flame, Marigold, range, scatter, swag, type ArtProps, type MotifSet } from "../kit";

/** A round clay pot standing on y = 0, painted round the belly. */
function Pot({ band = "#fff3d6" }: Readonly<{ band?: string }>) {
  return (
    <g>
      <path d="M-34-82h68l-7 14q31 12 31 38 0 30-58 30t-58-30q0-26 31-38z" fill="#c2592e" />
      <path d="M-55-40q55 20 110 0l2 10q-57 22-114 0z" fill={band} />
      {range(7).map((i) => (
        <circle key={i} cx={-42 + i * 14} cy={-32 + Math.sin((i / 6) * Math.PI) * 7} r="3.500" fill={i % 2 ? "#2f9e6e" : "#e0457b"} />
      ))}
      <ellipse cy="-82" rx="36" ry="7" fill="#e07a45" />
      <path d="M-40-58q-10 8-11 22" stroke="#fff" strokeOpacity="0.35" strokeWidth="6" fill="none" strokeLinecap="round" />
    </g>
  );
}

function Foam({ over }: Readonly<{ over: boolean }>) {
  return (
    <g fill="#fffaf0">
      {[-26, -10, 7, 23].map((x, i) => (
        <circle key={x} className="wm-pop" style={at(i * 0.15)} cx={x} cy={-87 - (i % 2) * 7} r={13 - (i % 2) * 2} />
      ))}
      {over && (
        <g className="wm-pour">
          <path d="M-34-86q34-26 68 0l2 8q-4 0-4 10v24q-5 9-10 0v-16q-6-8-12 0-5 8-10 0v-8q-7-7-12 2v30q-6 9-11 0v-34q-2-8-11-8z" />
          <circle cx="-48" cy="-66" r="6" />
          <circle cx="47" cy="-70" r="4.500" />
          <circle cx="-22" cy="-114" r="5" />
          <circle cx="18" cy="-118" r="7" />
        </g>
      )}
    </g>
  );
}

function Cane({ x, lean, h }: Readonly<{ x: number; lean: number; h: number }>) {
  return (
    <g transform={`translate(${x} 0) rotate(${lean})`}>
      <path d={`M-5 0v${-h}h10v${h}z`} fill="#8ab833" />
      {range(Math.floor(h / 30)).map((i) => (
        <path key={i} d={`M-6 ${-26 - i * 30}h12`} stroke="#4f7a17" strokeWidth="3.500" />
      ))}
      <path d={`M0 ${-h}q-34-22-46 8 20-20 46-2zM0 ${-h}q30-34 52-8-26-10-52 12zM0 ${-h}q-6-34 14-48-8 22-8 48z`} fill="#3f8f3a" />
    </g>
  );
}

function PotHero({ step }: Readonly<ArtProps>) {
  return (
    <g>
      <g transform="translate(0 262)">
        <Cane x={52} lean={-7} h={190} />
        <Cane x={76} lean={-2} h={168} />
        <Cane x={308} lean={7} h={190} />
        <Cane x={284} lean={2} h={162} />
      </g>
      <g transform="translate(180 226)">
        <path d="M-66 30l18-30h22l-12 30zM66 30L48 0H26l12 30z" fill="#7c4a2d" />
        <g transform="translate(0 30)">
          <Flame x={-22} y={0} s={1.1} />
          <Flame x={4} y={4} s={1.35} />
          <Flame x={28} y={0} />
        </g>
        <g transform="translate(0 -2) scale(1.18)">
          <Pot />
          <Foam over={step > 0} />
        </g>
      </g>
    </g>
  );
}

function Wheat({ x, lean }: Readonly<{ x: number; lean: number }>) {
  return (
    <g transform={`translate(${x} 0) rotate(${lean})`}>
      <path d="M0 0q-3-40 0-84" stroke="#d39a1e" strokeWidth="3" fill="none" />
      {range(5).map((i) => (
        <g key={i} fill="#f5c33b">
          <ellipse cx="-6" cy={-52 - i * 9} rx="4" ry="8" transform={`rotate(-32 -6 ${-52 - i * 9})`} />
          <ellipse cx="6" cy={-56 - i * 9} rx="4" ry="8" transform={`rotate(32 6 ${-56 - i * 9})`} />
        </g>
      ))}
      <ellipse cy="-100" rx="4" ry="9" fill="#f5c33b" />
    </g>
  );
}

const Sheaf = ({ n, spread }: Readonly<{ n: number; spread: number }>) => (
  <g>
    {range(n).map((i) => (
      <Wheat key={i} x={(i - (n - 1) / 2) * 5} lean={(i - (n - 1) / 2) * spread} />
    ))}
    <path d="M-20-30q20 9 40 0l1 9q-21 10-42 0z" fill="#c0392b" />
  </g>
);

/** The butter pot hung high, as for Janmashtami. One tap and the butter spills. */
export function ButterPot({ broken }: Readonly<{ broken: boolean }>) {
  return (
    <g>
      <path d="M0-150v52M0-98L-40-50M0-98l40 48" stroke="#e8c37a" strokeWidth="3" fill="none" />
      <g className="wm-sway">
        <path d="M-30-58h60l-6 10q26 10 26 34 0 30-50 30t-50-30q0-24 26-34z" fill="#c2592e" />
        <path d="M-47-20q47 16 94 0v9q-47 16-94 0z" fill="#fff3d6" />
        <ellipse cy="-58" rx="32" ry="7" fill="#e07a45" />
        <path d="M-27-60q2-20 18-16 4-16 18-8 18-6 18 24-27 10-54 0z" fill="#fffdf4" />
        <path d="M-20-56v16q4 8 8 0v-14M12-56v26q4 8 8 0v-28" fill="#fffdf4" />
        {broken && (
          <g fill="#fffdf4">
            {range(9).map((i) => (
              <circle key={i} className="wm-burst" style={at(i * 0.04)} cx={(i - 4) * 16} cy={-70 - scatter(i, 5, 30) + Math.abs(i - 4) * 14} r={4 + (i % 3) * 2} />
            ))}
          </g>
        )}
      </g>
    </g>
  );
}

/** A modak: a pleated dumpling drawn to a tip. */
function Modak({ x, y, s = 1 }: Readonly<{ x: number; y: number; s?: number }>) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <path d="M0-52q4 10 18 18t12 24q-4 12-30 12t-30-12q-2-16 12-24T0-52z" fill="#fff0cf" />
      <path d="M0-50Q-20-24-18 0M0-50Q-7-22-6 1M0-50Q7-22 6 1M0-50Q20-24 18 0" stroke="#d9a85c" strokeWidth="2" fill="none" />
    </g>
  );
}

const Plate = () => (
  <g>
    <ellipse cy="4" rx="118" ry="22" fill="#c9891a" />
    <ellipse rx="118" ry="20" fill="#ffce4f" />
    <ellipse rx="96" ry="14" fill="#f2b230" />
  </g>
);

/** A toran: mango leaves and marigolds strung over the door. */
function Toran({ drop, s = 1 }: Readonly<{ drop: number; s?: number }>) {
  const n = 13;
  return (
    <g>
      <path d={`M0 0Q180 ${drop * 2} 360 0`} stroke="#d98a1f" strokeWidth="3" fill="none" />
      {range(n).map((i) => {
        const [x, y] = swag(i, n, drop);
        return (
          <g key={i} transform={`translate(${x} ${y}) scale(${s})`}>
            <g className="wm-swing" style={at(i * 0.05)}>
              <path d="M0 0q-15 18-10 36T0 58q11-6 11-24T0 0z" fill={i % 2 ? "#2f8f43" : "#48a83f"} />
              <path d="M0 4v46" stroke="#bfe58a" strokeWidth="1.500" />
              <Marigold x={0} y={2} r={9} />
            </g>
          </g>
        );
      })}
    </g>
  );
}

const harvest: MotifSet = {
  "pongal-pot": {
    place: "ground",
    Icon: () => (
      <g transform="translate(0 46) scale(0.78)">
        <Pot />
        <Foam over />
      </g>
    ),
    Hero: PotHero,
    absorbs: ["sugarcane"],
    touch: { label: "Let it boil over", steps: 1 }
  },
  sugarcane: {
    place: "ground",
    Icon: () => (
      <g transform="translate(0 50) scale(0.62)">
        <Cane x={-14} lean={-8} h={120} />
        <Cane x={6} lean={2} h={132} />
        <Cane x={20} lean={10} h={108} />
      </g>
    )
  },
  wheat: {
    place: "ground",
    Icon: () => (
      <g transform="translate(0 50) scale(0.9)">
        <Sheaf n={5} spread={9} />
      </g>
    ),
    Hero: () => (
      <g>
        {[80, 180, 280].map((x, i) => (
          <g key={x} transform={`translate(${x} ${i === 1 ? 262 : 250}) scale(${i === 1 ? 1.9 : 1.4})`}>
            <g className="wm-sway" style={at(i * 0.2)}>
              <Sheaf n={7} spread={8} />
            </g>
          </g>
        ))}
      </g>
    )
  },
  "butter-pot": {
    place: "top",
    Icon: () => (
      <g transform="translate(0 34) scale(0.55)">
        <ButterPot broken={false} />
      </g>
    ),
    Hero: ({ step }) => (
      <g transform="translate(180 188) scale(1.25)">
        <ButterPot broken={step > 0} />
      </g>
    ),
    touch: { label: "Break the butter pot", steps: 1 }
  },
  modak: {
    place: "ground",
    Icon: () => (
      <g>
        <Modak x={-18} y={46} s={0.85} />
        <Modak x={20} y={48} />
      </g>
    ),
    Hero: ({ step }) => (
      <g transform="translate(180 238) scale(1.15)">
        <Plate />
        {[
          [-62, -2],
          [62, -2],
          [-31, -34],
          [31, -34],
          [0, -68],
          [-31, 6],
          [31, 6]
        ].map(([x, y], i) => (
          <g key={`${x},${y}`} className={i < 2 + step * 5 ? "wm-rise" : undefined} style={at(i * 0.1)} opacity={i < 2 + step * 5 ? 1 : 0}>
            <Modak x={x} y={y} />
          </g>
        ))}
      </g>
    ),
    touch: { label: "Serve the modak", steps: 1 }
  },
  "mango-leaves": {
    place: "top",
    wide: true,
    Icon: () => <Toran drop={22} />,
    absorbs: ["marigold"],
    Hero: () => (
      <g>
        <g transform="translate(0 20)">
          <Toran drop={34} s={1.25} />
        </g>
        <g transform="translate(180 250) scale(0.95)">
          <path d="M-18-86q-34-8-40-44 30 2 44 34zM18-86q34-8 40-44-30 2-44 34zM-4-90q-18-30 0-58 20 28 6 58z" fill="#48a83f" />
          <circle cy="-100" r="22" fill="#8a5a2b" />
          <Pot band="#ffce4f" />
          <Marigold x={-70} y={-12} r={18} />
          <Marigold x={72} y={-14} r={16} colour="#ff6a3d" />
          <Marigold x={-100} y={-2} r={12} colour="#ff6a3d" />
          <Marigold x={102} y={-4} r={13} />
        </g>
      </g>
    )
  }
};

export default harvest;
