/** Flowers: marigold strings, the Onam carpet, the lotus, the boat and the olive branch. */
import { at, Bloom, Diya, Marigold, polar, range, scatter, starPath, swag, type ArtProps, type MotifSet } from "../kit";

/** Strings of marigolds, hanging. */
function Strings({ xs, n }: Readonly<{ xs: number[]; n: number }>) {
  return (
    <g>
      {xs.map((x, k) => (
        <g key={x} transform={`translate(${x} 0)`}>
          <g className="wm-swing" style={at(k * 0.12)}>
            <path d={`M0 -4V${n * 17 - (k % 2) * 30}`} stroke="#2f8f43" strokeWidth="2" />
            {range(n - (k % 2) * 2).map((i) => (
              <Marigold key={i} x={0} y={8 + i * 17} r={10} colour={i % 3 === 2 ? "#ff6a3d" : "#ff9a1f"} />
            ))}
          </g>
        </g>
      ))}
    </g>
  );
}

function Garland({ drop }: Readonly<{ drop: number }>) {
  return (
    <g>
      {range(25).map((i) => {
        const [x, y] = swag(i, 25, drop);
        return (
          <g key={i} className="wm-pop" style={at(i * 0.03)}>
            <Marigold x={x} y={y + 4} r={10} colour={i % 2 ? "#ff6a3d" : "#ff9a1f"} />
          </g>
        );
      })}
    </g>
  );
}

const RINGS = [
  { r: 142, colour: "#1f7a4d", n: 34 },
  { r: 120, colour: "#fff6e0", n: 30 },
  { r: 98, colour: "#ff6a3d", n: 24 },
  { r: 74, colour: "#ffc233", n: 18 },
  { r: 50, colour: "#b5179e", n: 12 },
  { r: 26, colour: "#fff6e0", n: 8 }
];

/** The pookalam: rings of petals that grow from the middle outwards. */
function Carpet() {
  return (
    <g>
      {RINGS.map((ring, k) => (
        <g key={ring.r} className="wm-grow" style={at((RINGS.length - 1 - k) * 0.5)}>
          <circle r={ring.r} fill={ring.colour} />
          {range(ring.n).map((i) => {
            const [x, y] = polar(0, 0, ring.r - 3, (i * 360) / ring.n);
            return <circle key={i} cx={x} cy={y} r={ring.r / ring.n + 5} fill={ring.colour} />;
          })}
        </g>
      ))}
      <g className="wm-pop" style={at(3)}>
        <Bloom x={0} y={0} r={20} colour="#ff4f81" />
      </g>
    </g>
  );
}

/** Bathukamma: rings of flowers stacked to a point on a brass plate. */
function Stack() {
  const tiers = [
    [96, "#e0457b"], [82, "#ffb930"], [68, "#fff6e0"], [55, "#ff6a3d"], [42, "#b5179e"], [29, "#ffb930"]
  ] as const;
  return (
    <g>
      <ellipse cy="12" rx="124" ry="17" fill="#d9952a" />
      {tiers.map(([r, colour], k) => (
        <g key={r} className="wm-pop" style={at(k * 0.4)}>
          {range(Math.round(r / 7)).map((i, _, all) => (
            <Bloom key={i} x={-r + (i * 2 * r) / (all.length - 1)} y={-k * 23 - 6 + Math.sin((i / (all.length - 1)) * Math.PI) * 7} r={15} colour={colour} />
          ))}
        </g>
      ))}
      <g transform="translate(0 -142) scale(0.5)">
        <Lotus />
      </g>
    </g>
  );
}

/** A long snake boat with its oars and parasols. */
export function Boat() {
  return (
    <g>
      {range(7).map((i) => (
        <path key={i} d={`M${-66 + i * 22} -4l-16 30`} stroke="#6b3d1e" strokeWidth="4" strokeLinecap="round" />
      ))}
      <path d="M-112-14Q-80 12 0 12T86-6q22-14 26-44-18 12-18 30-30 14-94 14z" fill="#8a4b22" />
      <path d="M-100-2Q-40 12 40 8" stroke="#ffce4f" strokeWidth="3" fill="none" />
      {range(6).map((i) => (
        <circle key={i} cx={-64 + i * 22} cy="-16" r="6.500" fill="#14203a" opacity="0.8" />
      ))}
      {[-46, 20].map((x) => (
        <g key={x} transform={`translate(${x} -20)`}>
          <path d="M0 4v-36" stroke="#6b3d1e" strokeWidth="3" />
          <path d="M-22-30q22-26 44 0z" fill="#e5383b" />
          <path d="M-22-30h44" stroke="#ffce4f" strokeWidth="4" strokeDasharray="1 6" strokeLinecap="round" />
        </g>
      ))}
    </g>
  );
}

function Lotus({ lit }: Readonly<{ lit?: boolean }>) {
  const petal = (turn: number, fill: string, h: number, delay: number) => (
    <g key={`${turn}-${h}`} transform={`rotate(${turn})`}>
      <path className="wm-grow" style={at(delay)} d={`M0 0q-${h * 0.34} -${h * 0.5} 0 -${h}q${h * 0.34} ${h * 0.5} 0 ${h}z`} fill={fill} />
    </g>
  );
  return (
    <g>
      <ellipse cy="6" rx="62" ry="12" fill="#1f7a4d" />
      {lit && <circle cy="-30" r="58" fill="#fff3c4" opacity="0.14" />}
      {[-72, -36, 36, 72].map((t, i) => petal(t, "#f06ca8", 66, 0.5 + i * 0.1))}
      {petal(0, "#f06ca8", 80, 0.3)}
      {[-48, -20, 20, 48].map((t, i) => petal(t, "#ff9cc8", 56, 0.2 + i * 0.08))}
      {petal(0, "#ffc4dd", 46, 0)}
    </g>
  );
}

function Olive({ s }: Readonly<{ s: number }>) {
  return (
    <g transform={`scale(${s}) rotate(-18)`}>
      <path d="M-48 14Q0 6 48-16" stroke="#6b7c3a" strokeWidth="3" fill="none" strokeLinecap="round" />
      {range(6).map((i) => {
        const x = -34 + i * 15;
        const y = 12 - i * 5;
        return (
          <g key={i} fill="#8fae4e">
            <ellipse cx={x} cy={y - 10} rx="5" ry="12" transform={`rotate(28 ${x} ${y - 10})`} />
            <ellipse cx={x + 6} cy={y + 8} rx="5" ry="12" transform={`rotate(110 ${x + 6} ${y + 8})`} />
          </g>
        );
      })}
    </g>
  );
}

/** A brass basket heaped with flowers. */
function Basket() {
  const heap = [[-46, -44], [-16, -54], [16, -54], [46, -44], [-30, -72], [0, -78], [30, -72], [-14, -96], [14, -96], [0, -114]];
  return (
    <g>
      {heap.map(([x, y], i) => (
        <g key={`${x},${y}`} className="wm-pop" style={at((heap.length - i) * 0.08)}>
          <Marigold x={x} y={y} r={20} colour={i % 3 === 1 ? "#ff6a3d" : "#ff9a1f"} />
        </g>
      ))}
      <path d="M-72-40h144q-10 44-72 44t-72-44z" fill="#d9952a" />
      <path d="M-72-40h144" stroke="#ffd75e" strokeWidth="7" strokeLinecap="round" />
    </g>
  );
}

function MarigoldHero({ step, also }: Readonly<ArtProps>) {
  return (
    <g>
      <g transform="translate(0 8)">
        <Garland drop={40} />
        <Strings xs={[22, 58, 302, 338]} n={9} />
      </g>
      <g transform="translate(180 250)">
        {also.has("diya") ? <Diya x={-4} y={0} s={1.8} lit={step > 0} /> : <Basket />}
        <Marigold x={-92} y={-8} r={22} />
        <Marigold x={92} y={-8} r={22} colour="#ff6a3d" />
        <Marigold x={-126} y={4} r={14} colour="#ff6a3d" />
        <Marigold x={126} y={4} r={14} />
      </g>
      {also.has("star") && (
        <g className="wm-pop" style={at(0.4)}>
          <path d={starPath(180, 96, 30)} fill="#f2a900" />
        </g>
      )}
      {step > 0 && (
        <g>
          {range(34).map((i) => (
            <g key={i} className="wm-fall" style={at(scatter(i, 2, 1))}>
              <ellipse cx={20 + scatter(i, 5, 320)} cy={40 + scatter(i, 9, 190)} rx="6" ry="3.500" fill={i % 3 ? "#ff9a1f" : "#e0457b"} transform={`rotate(${i * 47} ${20 + scatter(i, 5, 320)} ${40 + scatter(i, 9, 190)})`} />
            </g>
          ))}
        </g>
      )}
    </g>
  );
}

const flowers: MotifSet = {
  marigold: {
    place: "top",
    wide: true,
    Icon: () => <Strings xs={[14, 40, 320, 346]} n={7} />,
    Hero: MarigoldHero,
    absorbs: ["mango-leaves", "diya", "star"],
    touch: { label: "Shower the petals", steps: 1 }
  },
  "flower-carpet": {
    place: "ground",
    Icon: () => (
      <g transform="translate(0 30) scale(0.34 0.15)">
        <Carpet />
      </g>
    ),
    Hero: ({ also }) =>
      also.has("lotus") ? (
        <g>
          <g transform="translate(180 250) scale(1.12)">
            <Stack />
          </g>
          {also.has("marigold") && <Strings xs={[16, 44, 316, 344]} n={7} />}
        </g>
      ) : (
      <g>
        {also.has("boat") && (
          <g className="wm-drift">
            <g transform="translate(190 52) scale(0.82)">
              <Boat />
            </g>
          </g>
        )}
        <g transform={also.has("boat") ? "translate(180 176) scale(1.14 0.66)" : "translate(180 160) scale(1.16 0.82)"}>
          <Carpet />
        </g>
      </g>
    ),
    absorbs: ["boat", "lotus", "marigold"]
  },
  boat: {
    place: "ground",
    Icon: () => (
      <g className="wm-drift">
        <g transform="translate(0 20) scale(0.5)">
          <Boat />
        </g>
      </g>
    ),
    Hero: () => (
      <g>
        <g className="wm-drift">
          <g transform="translate(180 192) scale(1.4)">
            <Boat />
          </g>
        </g>
        <path d="M20 226q20-10 40 0t40 0 40 0 40 0 40 0 40 0 40 0 40 0M60 248q20-10 40 0t40 0 40 0 40 0 40 0 40 0" stroke="#fff" strokeOpacity="0.5" strokeWidth="4" fill="none" strokeLinecap="round" />
      </g>
    )
  },
  lotus: {
    place: "ground",
    Icon: () => (
      <g transform="translate(0 40) scale(0.75)">
        <Lotus />
      </g>
    ),
    Hero: ({ step }) => (
      <g transform="translate(180 224) scale(1.9)">
        <Lotus lit={step > 0} />
      </g>
    )
  },
  "olive-branch": {
    place: "sky",
    Icon: () => (
      <g className="wm-drift">
        <Olive s={0.9} />
      </g>
    ),
    Hero: () => (
      <g transform="translate(180 140)">
        <g className="wm-drift">
          <Olive s={2.4} />
        </g>
      </g>
    )
  }
};

export default flowers;
